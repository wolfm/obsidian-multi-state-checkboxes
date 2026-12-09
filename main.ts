import type { EditorView } from "@codemirror/view";
import {
  App,
  ButtonComponent,
  DropdownComponent,
  Editor,
  MarkdownPostProcessorContext,
  MarkdownView,
  Menu,
  Plugin,
  PluginSettingTab,
  TFile,
  setIcon,
  setTooltip,
} from "obsidian";

interface Status {
  char: string;
  name: string;
}

interface CheckboxStatesSettings {
  statuses: Status[];
  cycle: string[];
}

export enum CycleDirection {
  Next = 1,
  Previous = -1,
}

const DEFAULT_SETTINGS: CheckboxStatesSettings = {
  statuses: [
    { char: " ", name: "Not Started" },
    { char: "/", name: "In Progress" },
    { char: "x", name: "Complete" },
    { char: "-", name: "Cancelled" },
  ],
  cycle: [" ", "/", "x"],
};

// Suggestions offered by the "Add status" button, in priority order. The first
// suggestion whose character isn't already in use is added.
const NEW_STATUS_SUGGESTIONS: Status[] = [
  { char: "i", name: "Info" },
  { char: "?", name: "Question" },
  { char: "!", name: "Important" },
  { char: "*", name: "Starred" },
  { char: ">", name: "Forwarded" },
  { char: "<", name: "Scheduled" },
];

// Before the task's own list marker, a line can hold quote markers (">") and
// other list markers, in any order: "> - [ ] a" is a task in a quote or a
// callout, "- - [ ] a" a list item that starts with another one, and
// "- > - [ ] a" a list item that starts with a quote. All of that sits inside
// group 1, so group 2 is still the status character and setLineCheckboxStatus
// keeps the prefix as it was. The last marker before "[" must be a list
// marker, so "> [!note]" and "- > [ ] a" are not tasks.
// An ordered list marker is digits and then "." or ")". CommonMark stops at 9
// digits, but Obsidian draws the checkbox for any number of them, in reading
// view and in Live Preview, so we do too.
// Each repeat is a ">" or a marker and the one space after it, with only the
// spaces before it in front, so a long line cannot be split in many ways and
// the regex stays fast.
// After "]" comes whitespace or the end of the line, as in GFM, so link text
// like "- [a](url)" is not a task. The rest is [\s\S]* and not .* because "."
// skips U+2028 and U+2029, which are plain text in a Markdown line.
export const CHECKBOX_LINE_REGEX =
  /^((?:\s*(?:>|(?:[-*+]|\d+[.)])\s))*\s*(?:[-*+]|\d+[.)])\s+\[)(.)(\](?=\s|$)[\s\S]*)$/;

/**
 * Gets the checkbox status character if the line contains a checkbox.
 *
 * @param line - The line of text to inspect.
 * @returns The status character, or `null` if the line is not a checkbox.
 */
export function getLineCheckboxStatusChar(line: string): string | null {
  const matches = line.match(CHECKBOX_LINE_REGEX);
  return matches ? matches[2] : null;
}

/**
 * Returns the input line with its checkbox status character replaced by `newChar`.
 *
 * @param line - The line of text to update.
 * @param newChar - The replacement status character.
 * @returns The updated line, or `null` if the line is not a checkbox.
 */
export function setLineCheckboxStatus(line: string, newChar: string): string | null {
  const matches = line.match(CHECKBOX_LINE_REGEX);
  if (!matches) return null;
  return matches[1] + newChar + matches[3];
}

/**
 * Returns the index of the checkbox status character within the line.
 *
 * A task can hold another task on the same line, "- [ ] - [ ] a", and reading
 * view draws a checkbox for each. `nth` picks one of them, 0 for the first.
 * Obsidian reads what follows a "]" as the content of that task's item, so we
 * look for the next task there as if it were a line of its own.
 *
 * @param line - The line of text to inspect.
 * @param nth - Which checkbox of the line, 0 for the first.
 * @returns The character index, or `null` if the line has no such checkbox.
 */
export function getLineCheckboxStatusCharPos(line: string, nth = 0): number | null {
  let start = 0;
  for (let i = 0; ; i++) {
    const matches = line.slice(start).match(CHECKBOX_LINE_REGEX);
    if (!matches) return null;
    const pos = start + matches[1].length;
    if (i === nth) return pos;
    start = pos + 2;
  }
}

/**
 * Splits text into lines without their endings, plus the ending that followed
 * each line. LF, CRLF and lone CR (old Mac files) all count as a line ending,
 * so `lines` never carries a stray "\r" and the regexes can match cleanly.
 * `endings[i]` is the ending after `lines[i]`; the last line has none.
 *
 * @param content - The full file text.
 * @returns The lines and the endings between them.
 */
export function splitLines(content: string): { lines: string[]; endings: string[] } {
  // The capture group makes split() keep the separators at the odd indexes.
  const parts = content.split(/(\r\n|\r|\n)/);
  const lines: string[] = [];
  const endings: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) lines.push(parts[i]);
    else endings.push(parts[i]);
  }
  return { lines, endings };
}

/**
 * Inverse of `splitLines`: puts each line back with its own ending, so a file
 * comes back byte for byte, mixed endings included.
 */
export function joinLines(lines: string[], endings: string[]): string {
  let out = "";
  for (let i = 0; i < lines.length; i++) out += lines[i] + (endings[i] ?? "");
  return out;
}

// A fence (``` or ~~~) after at most 3 spaces. 4 spaces would make it indented
// code, and anything else in front (a list marker, a ">") makes the line part
// of another block. A backtick fence cannot have a backtick after it on the
// line ("```a``` b" is inline code), a tilde fence can.
const FENCE_LINE_REGEX = /^ {0,3}(?:`{3,}[^`]*$|~{3,})/;

/**
 * Tells whether `line` opens a fenced code block at the top level of a note. We
 * only call it on the first line of a rendered section or widget, and then the
 * whole section is that code block. Obsidian never renders task checkboxes from
 * a fenced block itself, so a checkbox in it was drawn by a code block processor
 * of another plugin (Tasks, Dataview). A blockquote that opens with a fence is
 * different: the code block is only its first part, and real tasks can follow.
 * Code blocks nested like that are caught by their `block-language-*` class
 * instead, see `isDrawnByOtherPlugin`.
 */
export function isCodeFenceLine(line: string): boolean {
  return FENCE_LINE_REGEX.test(line);
}

/**
 * Returns the position of the status character of the `nth` checkbox of `line`
 * when its status is `expectedChar`, or `null` otherwise. With `expectedChar`
 * null any status is accepted.
 */
function checkboxCharPosIfStatus(line: string, expectedChar: string | null, nth = 0): number | null {
  const pos = getLineCheckboxStatusCharPos(line, nth);
  if (pos === null) return null;
  if (expectedChar !== null && line[pos] !== expectedChar) return null;
  return pos;
}

/**
 * Replaces the status character at `lines[lineIdx][pos]` with `transform` of it
 * and joins the file back. Every other character and every line ending stays
 * exactly as it was, so a file that mixes endings only changes by this one
 * character.
 */
function transformCharAt(
  lines: string[],
  endings: string[],
  lineIdx: number,
  pos: number,
  transform: (cur: string) => string,
): string {
  const line = lines[lineIdx];
  lines[lineIdx] = line.slice(0, pos) + transform(line[pos]) + line.slice(pos + 1);
  return joinLines(lines, endings);
}

/**
 * Drops one byte order mark (U+FEFF) from the start of `text`. Notepad and
 * PowerShell 5 save UTF-8 files with one. `vault.process()` gives us the file
 * with the mark, but the text reading view rendered from has it stripped, so we
 * compare without it. The mark adds no line, so line numbers stay the same, and
 * we keep it in the file we write back.
 */
function withoutBom(text: string): string {
  return text.startsWith("﻿") ? text.slice(1) : text;
}

/**
 * Applies `transform` to the `nth` checkbox (0 for the first) on line `lineIdx`
 * (0-based) of `content`, but only after checking that this really is the
 * checkbox that was clicked: it must have the status reading view showed
 * (`expectedChar`), and when we have the text reading view rendered from, that
 * text must be the whole file as it is now. Comparing just the one line is not enough: a heading embed
 * renders an excerpt and counts lines from it, and a note often has the same
 * task under several headings, so the line can match while being the wrong one.
 * The whole-text check also catches a render that is older than the file.
 * A byte order mark at the start of the file is ignored in that check: see
 * `withoutBom`.
 *
 * @returns The updated file text, or `null` when a check fails, so the caller
 *   leaves the file alone instead of editing a line it is not sure about.
 */
export function transformCheckboxAtLine(
  content: string,
  lineIdx: number,
  expectedChar: string,
  transform: (cur: string) => string,
  renderedText: string | null = null,
  nth = 0,
): string | null {
  const { lines, endings } = splitLines(content);
  if (lineIdx < 0 || lineIdx >= lines.length) return null;
  if (renderedText !== null && withoutBom(splitLines(renderedText).lines.join("\n")) !== withoutBom(lines.join("\n"))) {
    return null;
  }
  const pos = checkboxCharPosIfStatus(lines[lineIdx], expectedChar, nth);
  if (pos === null) return null;
  return transformCharAt(lines, endings, lineIdx, pos, transform);
}

/**
 * Reads the `data-task` attribute Obsidian puts on a rendered task `li`. A blank
 * checkbox has an empty value, so we turn that back into a space.
 *
 * @returns The status character, or `null` if the attribute is missing or odd.
 */
export function taskCharFromDataTask(dataTask: string | null): string | null {
  if (dataTask === null) return null;
  if (dataTask === "") return " ";
  return dataTask.length === 1 ? dataTask : null;
}

/**
 * Turns the `data-line` of a rendered checkbox into a 0-based source line.
 * Obsidian writes `data-line` relative to the start of the rendered block (the
 * section in reading view, the widget in live preview), so we add that start.
 *
 * @returns The source line, or `null` if `data-line` is missing or not a
 *   non-negative whole number (checkboxes drawn by other plugins have none).
 */
export function sourceLineFromDataLine(blockStartLine: number, dataLine: string | null): number | null {
  if (dataLine === null || !/^\d+$/.test(dataLine)) return null;
  return blockStartLine + parseInt(dataLine, 10);
}

/** What we know about a checkbox clicked in reading view. */
export interface ReadingViewClick {
  /** Exact 0-based source line (section start + data-line), or `null` if unknown. */
  line: number | null;
  /** The text the section was rendered from, used to spot a stale render. */
  renderedText: string | null;
  /** The status the checkbox showed (from `data-task`), or `null` if unknown. */
  expectedChar: string | null;
  /** Which checkbox of the line it is, 0 (the default) for the first. */
  nth?: number;
}

/**
 * Works out the new file text for a checkbox clicked in reading view. We only
 * edit an exact line, and only when it passes the checks in
 * `transformCheckboxAtLine`. With no line, or when a check fails, we change
 * nothing. We used to count rendered checkboxes in that case, but the count
 * kept going wrong (fences in lists, HTML comments, indented code), and most
 * tasks share the blank status, so the status check could not catch it. A click
 * that does nothing beats a click that changes the wrong task.
 */
export function applyReadingViewClick(
  content: string,
  click: ReadingViewClick,
  transform: (cur: string) => string,
): string {
  if (click.line === null || click.expectedChar === null) return content;
  const { line, expectedChar, renderedText, nth } = click;
  const exact = transformCheckboxAtLine(content, line, expectedChar, transform, renderedText, nth);
  return exact ?? content;
}

/**
 * Returns the next character in the cycle relative to `currentChar`.
 *
 * If the cycle is empty, returns `currentChar` unchanged. If `currentChar` is
 * not in the cycle, returns the first character in the cycle.
 *
 * @param currentChar - The current status character.
 * @param cycle - The ordered list of characters in the cycle.
 * @param direction - The direction to step in the cycle.
 * @returns The next character in the cycle.
 */
export function stepCycle(currentChar: string, cycle: string[], direction: CycleDirection): string {
  const idx = cycle.indexOf(currentChar);

  if (cycle.length === 0) return currentChar;
  if (idx === -1) return cycle[0];

  return cycle[(idx + direction + cycle.length) % cycle.length];
}

/**
 * Returns an alphanumeric slug for a character so it can be embedded in a command id.
 *
 * Alphanumeric characters are returned as-is; a space becomes `"space"`; any
 * other character becomes `"u"` followed by its hex code point (e.g. `"u2f"`
 * for `/`).
 *
 * @param c - The character to slugify.
 * @returns The alphanumeric slug.
 */
export function charSlug(c: string): string {
  if (c === " ") return "space";
  if (/^[a-zA-Z0-9]$/.test(c)) return c;
  return "u" + c.charCodeAt(0).toString(16);
}

/**
 * Surrounds a checkbox character with `[` and `]` for display.
 *
 * @param c - The checkbox status character.
 * @returns The bracketed label (e.g. `"[x]"`).
 */
export function charLabel(c: string): string {
  return `[${c}]`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object";
}

function isStatus(v: unknown): v is Status {
  return isPlainObject(v) && typeof v.char === "string" && v.char.length === 1 && typeof v.name === "string";
}

/** Applies `transform` to the status of the one checkbox it was made for. */
type CheckboxEdit = (transform: (cur: string) => string) => void;

export default class CheckboxStatesPlugin extends Plugin {
  settings!: CheckboxStatesSettings;

  // Snapshot of `settings.statuses` at the time we registered hotkey commands
  // in `onload`. Used by `isStatusesDirty` to detect when the live statuses
  // have diverged from what the command palette currently reflects.
  private statusesAtLoad: Status[] = [];

  // Post processor context of every section rendered in reading view, keyed by
  // the section element. A click climbs from the checkbox to its section and uses
  // this to find the source file and the section's start line. A WeakMap so
  // sections Obsidian throws away don't stay in memory.
  private sectionContexts = new WeakMap<HTMLElement, MarkdownPostProcessorContext>();

  // True when we handled the last mousedown, so we also block the click that
  // ends the same press. See onCheckboxClickSuppress.
  private mousedownHandled = false;

  async onload() {
    await this.loadSettings();
    this.statusesAtLoad = this.settings.statuses.map((s) => ({ ...s }));

    this.addCommand({
      id: "cycle-next",
      name: "Cycle to next status",
      editorCallback: (editor) => this.applyToEditorSelection(editor, this.cycleTransform(CycleDirection.Next)),
    });

    this.addCommand({
      id: "cycle-prev",
      name: "Cycle to previous status",
      editorCallback: (editor) => this.applyToEditorSelection(editor, this.cycleTransform(CycleDirection.Previous)),
    });

    // Add set status commands for each defined status
    for (const status of this.settings.statuses) {
      this.addCommand({
        id: `set-status-${charSlug(status.char)}`,
        name: `Set status: ${charLabel(status.char)} ${status.name}`,
        editorCallback: (editor) => this.applyToEditorSelection(editor, () => status.char),
      });
    }

    // If user right-clicks on a line containing a checkbox, add state-switch options to the context menu
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        const cursor = editor.getCursor();
        const line = editor.getLine(cursor.line);
        if (getLineCheckboxStatusChar(line) === null) return;
        menu.addSeparator();
        this.addStatusMenuItems(menu, (char) => this.applyToEditorSelection(editor, () => char));
      }),
    );

    // A note opened in a new window lives in that window's own document, and a
    // click there never reaches the main one. So we listen in every window that
    // holds a note now, and in each one opened later.
    const documents = new Set<Document>([document]);
    this.app.workspace.iterateAllLeaves((leaf) => documents.add(leaf.view.containerEl.ownerDocument));
    documents.forEach((doc) => this.listenForCheckboxClicks(doc));
    this.registerEvent(this.app.workspace.on("window-open", (win) => this.listenForCheckboxClicks(win.doc)));

    // Reading view only tells a post processor which file a section comes from
    // and where it starts. We record that so a click maps to the exact line.
    this.registerMarkdownPostProcessor((el, ctx) => {
      this.sectionContexts.set(el, ctx);
    });

    this.addSettingTab(new CheckboxStatesSettingTab(this.app, this));
  }

  private listenForCheckboxClicks(doc: Document) {
    // Add a context menu with state-switch options when user right-clicks directly on a checkbox widget.
    // Necessary because right-click on a checkbox widget doesn't trigger `editor-menu`.
    this.registerDomEvent(doc, "contextmenu", this.onCheckboxContextmenu.bind(this), { capture: true });

    // Intercept native checkbox toggle. Obsidian wires its handler on
    // `mousedown` for live-preview widgets, so `click` is too late for the
    // source change — but we still need to suppress `click` to avoid the
    // browser briefly flipping the checkbox visual before CodeMirror redraws.
    this.registerDomEvent(doc, "mousedown", this.onCheckboxMousedown.bind(this), { capture: true });
    this.registerDomEvent(doc, "click", this.onCheckboxClickSuppress.bind(this), { capture: true });
  }

  async loadSettings() {
    const settingsRaw: unknown = await this.loadData();
    const settingsObj = isPlainObject(settingsRaw) ? settingsRaw : {};

    // Load statuses
    const loadedStatuses = Array.isArray(settingsObj.statuses) ? settingsObj.statuses.filter(isStatus) : [];
    const statuses = loadedStatuses.length > 0 ? loadedStatuses : DEFAULT_SETTINGS.statuses.map((s) => ({ ...s }));

    // Load cycle
    const definedChars = new Set(statuses.map((s) => s.char));
    const cycleRaw = Array.isArray(settingsObj.cycle) ? settingsObj.cycle : DEFAULT_SETTINGS.cycle;
    const cycle = cycleRaw.filter((c): c is string => typeof c === "string" && definedChars.has(c));

    this.settings = { statuses, cycle };
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  /**
   * Returns true if the current statuses differ from the snapshot taken at
   * plugin load. Hotkey commands are registered once in `onload`, so any
   * char or name change (and any add or remove) leaves the command palette
   * stale until the plugin is reloaded. Order is ignored — commands are
   * registered independently.
   */
  isStatusesDirty(): boolean {
    const cmp = (a: Status, b: Status) => (a.char < b.char ? -1 : a.char > b.char ? 1 : 0);
    const before = [...this.statusesAtLoad].sort(cmp);
    const after = [...this.settings.statuses].sort(cmp);
    if (before.length !== after.length) return true;
    return before.some((s, i) => s.char !== after[i].char || s.name !== after[i].name);
  }

  /**
   * Returns a transform that steps through the cycle defined in the plugin settings.
   *
   * @param direction - The direction to step in the cycle.
   * @returns A transform mapping the current status character to the next one in the cycle.
   */
  private cycleTransform(direction: CycleDirection): (current: string) => string {
    return (cur) => stepCycle(cur, this.settings.cycle, direction);
  }

  /**
   * Adds a "Set status" item to `menu` for each defined status. Each item invokes
   * `onPick` with the chosen status character.
   *
   * @param menu - The menu to append items to.
   * @param onPick - Callback invoked with the chosen status character.
   */
  private addStatusMenuItems(menu: Menu, onPick: (char: string) => void) {
    for (const status of this.settings.statuses) {
      menu.addItem((item) =>
        item.setTitle(`Set status: ${charLabel(status.char)} ${status.name}`).onClick(() => onPick(status.char)),
      );
    }
  }

  /**
   * Applies `transform` to the checkbox status character on every line covered
   * by the editor's current selections (or the cursor line if there is no
   * selection). Lines without a checkbox are skipped, as are lines whose
   * transformed character is unchanged.
   *
   * @param editor - The editor to operate on.
   * @param transform - Maps the current status character to its replacement.
   */
  applyToEditorSelection(editor: Editor, transform: (currentChar: string) => string) {
    // Compute the set of selected line numbers from the union of line numbers covered by all cursors
    const selectedLineNums = new Set<number>();
    for (const selection of editor.listSelections()) {
      const startLine = Math.min(selection.anchor.line, selection.head.line);
      const endLine = Math.max(selection.anchor.line, selection.head.line);
      for (let lineNum = startLine; lineNum <= endLine; lineNum++) selectedLineNums.add(lineNum);
    }
    if (selectedLineNums.size === 0) selectedLineNums.add(editor.getCursor().line);

    // Apply transform function to all selected lines
    for (const lineNum of selectedLineNums) {
      const line = editor.getLine(lineNum);
      const charPos = getLineCheckboxStatusCharPos(line);
      if (charPos === null) continue;
      const currentChar = line[charPos];
      const newChar = transform(currentChar);
      if (newChar === currentChar) continue;
      editor.replaceRange(newChar, { line: lineNum, ch: charPos }, { line: lineNum, ch: charPos + 1 });
    }
  }

  /**
   * Returns the checkbox input element targeted by `event`, or `null` if the
   * event didn't land on a task-list checkbox.
   */
  private checkboxFromEvent(event: MouseEvent): HTMLInputElement | null {
    // Obsidian's instanceOf, unlike instanceof, also knows the checkboxes of a
    // popout window, which are made from that window's classes.
    const target = event.target as Node | null;
    if (!target?.instanceOf(HTMLInputElement)) return null;
    if (!target.classList.contains("task-list-item-checkbox")) return null;
    // We leave other plugins' checkboxes alone, so their own click handler runs
    // and toggles the task in the right file.
    if (isDrawnByOtherPlugin(target)) return null;
    return target;
  }

  /**
   * Works out where a click on `checkbox` edits the note, and returns a function
   * that applies a transform there. Call it right away: it holds positions in
   * the note as it is now. Returns `null` when we cannot tell for sure, and then
   * the handlers leave the event alone, so Obsidian's own toggle still works.
   * That is why we decide before we block anything: a click we block and then
   * cannot map leaves a checkbox that does nothing at all.
   */
  private checkboxEdit(checkbox: HTMLInputElement): CheckboxEdit | null {
    // A hover popover or a canvas card is in no Markdown view.
    const view = this.viewFromElement(checkbox);
    if (!view) return null;
    // An embedded note's tasks live in another file, and Obsidian toggles them
    // there itself. We only take a whole note embedded in reading view: it is
    // rendered with that note's own sections, so its lines map like any other.
    // A heading or block embed (![[note#B]]) renders only part of its note and
    // counts lines from there, and in Live Preview the embed can sit inside a
    // task line of this note, so we leave those to Obsidian.
    const embed = checkbox.closest(".markdown-embed, .internal-embed");
    const wholeNote = embed?.getAttribute("src")?.includes("#") === false;
    if (embed && (view.getMode() === "source" || !wholeNote)) return null;
    return view.getMode() === "source" ? this.livePreviewEdit(view, checkbox) : this.readingViewEdit(checkbox);
  }

  /**
   * Intercepts left-click on a checkbox widget we can map and cycles its status
   * forward, suppressing Obsidian's default toggle.
   */
  onCheckboxMousedown(event: MouseEvent) {
    this.mousedownHandled = false;
    // On a Mac, Ctrl+click is a right-click: the contextmenu that follows opens
    // our menu, and no click comes. Elsewhere a click does come, and we cycle
    // the task there (see onCheckboxClickSuppress).
    if (event.button !== 0 || event.ctrlKey) return;
    this.mousedownHandled = this.cycleCheckbox(event);
  }

  /**
   * Suppresses the `click` that ends a press whose `mousedown` we handled, so the
   * browser doesn't briefly flip the checkbox visual before CodeMirror redraws,
   * and Obsidian's own toggle doesn't run on top of our edit. We go by the
   * mousedown and not by the click's target, because the view can be drawn
   * again in between. A click from the keyboard has no mousedown (its detail is
   * 0), so it is never the end of a press we handled.
   *
   * Any other click on a checkbox we can map cycles it here. It comes from the
   * keyboard (Space on a focused checkbox), a screen reader, or a press on the
   * edge of the label around a Live Preview checkbox, which the browser passes
   * on to the checkbox. Left alone, Obsidian's toggle turns "[/]" into "[ ]".
   */
  onCheckboxClickSuppress(event: MouseEvent) {
    if (event.button !== 0) return;
    if (event.detail !== 0 && this.mousedownHandled) {
      this.mousedownHandled = false;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    this.cycleCheckbox(event);
  }

  /**
   * Cycles the checkbox `event` landed on to its next status, when we can map
   * it, and blocks the event so Obsidian's own toggle does not run too.
   *
   * @returns Whether it did.
   */
  private cycleCheckbox(event: MouseEvent): boolean {
    const target = this.checkboxFromEvent(event);
    const edit = target && this.checkboxEdit(target);
    if (!edit) return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    edit(this.cycleTransform(CycleDirection.Next));
    return true;
  }

  /**
   * Shows a status-picker context menu when the user right-clicks a checkbox
   * widget we can map. The note can change while the menu is open, so we work
   * out the edit again when an item is picked.
   */
  onCheckboxContextmenu(event: MouseEvent) {
    const target = this.checkboxFromEvent(event);
    if (!target || !this.checkboxEdit(target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    const menu = new Menu();
    this.addStatusMenuItems(menu, (char) => this.checkboxEdit(target)?.(() => char));
    menu.showAtMouseEvent(event);
  }

  /**
   * Returns the `MarkdownView` whose container contains `element`, or `null` if
   * no open leaf contains it.
   */
  private viewFromElement(element: HTMLElement): MarkdownView | null {
    let foundView: MarkdownView | null = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (foundView) return;
      const view = leaf.view;
      if (view instanceof MarkdownView && view.containerEl.contains(element)) {
        foundView = view;
      }
    });
    return foundView;
  }

  /**
   * The edit for a checkbox clicked in live-preview mode (see `checkboxEdit`).
   *
   * Live preview runs a CodeMirror editor, so we can map the DOM node directly
   * to a source position via `editorView.posAtDOM` and edit through the live
   * editor — both unavailable in reading mode. Tasks inside a rendered callout
   * are the exception: see the comment in the body.
   *
   * We dispatch the change directly through the CodeMirror `EditorView` rather
   * than via `editor.replaceRange`. Obsidian's wrapper sets `scrollIntoView` on
   * the transaction, which scrolls to the editor's cursor — not the edit site.
   * If the user's cursor is parked off-screen when they click a checkbox, that
   * jumps the viewport away from the click. A direct dispatch leaves scroll
   * untouched.
   */
  private livePreviewEdit(view: MarkdownView, checkbox: HTMLInputElement): CheckboxEdit | null {
    // @ts-expect-error - cm (CodeMirror) is not in the public type definitions
    const editorView = view.editor.cm as EditorView;
    const doc = editorView.state.doc;

    // 1-based CodeMirror line of the task, the status we expect to find there,
    // and which checkbox of the line it is.
    let lineNumber: number;
    let expectedChar: string | null = null;
    let nth = 0;

    if (isLivePreviewLineCheckbox(checkbox)) {
      // A task in a normal line: posAtDOM lands on that line.
      try {
        lineNumber = doc.lineAt(editorView.posAtDOM(checkbox)).number;
      } catch {
        return null;
      }
    } else if (checkbox.closest(".cm-line")) {
      // A widget inside a line, drawn by another plugin. posAtDOM would give us
      // the line around it, and its data-line counts from its own text.
      return null;
    } else {
      // A task in a rendered block, like a callout. The whole callout is one
      // widget, so posAtDOM only tells us where the widget starts. Obsidian puts
      // the task's line relative to that start in data-line, and its status in
      // data-task, so we add the two up and check the status before editing.
      const block = widgetRootOf(checkbox, editorView.contentDOM);
      if (!block) return null;
      let blockStartLine: number;
      try {
        blockStartLine = doc.lineAt(editorView.posAtDOM(block, 0)).number - 1;
      } catch {
        return null;
      }
      // A code block widget is another plugin's output (a Tasks or Dataview query),
      // its data-line is not a line of this file.
      if (isCodeFenceLine(doc.line(blockStartLine + 1).text)) return null;
      const line = sourceLineFromDataLine(blockStartLine, checkbox.getAttribute("data-line"));
      expectedChar = taskCharFromDataTask(checkbox.closest("li.task-list-item")?.getAttribute("data-task") ?? null);
      if (line === null || expectedChar === null || line >= doc.lines) return null;
      lineNumber = line + 1;
      nth = checkboxIndexOnLine(checkbox);
    }

    const docLine = doc.line(lineNumber);
    const charPos = checkboxCharPosIfStatus(docLine.text, expectedChar, nth);
    if (charPos === null) return null;

    return (transform) => {
      const currentChar = docLine.text[charPos];
      const newChar = transform(currentChar);
      if (newChar === currentChar) return;

      const charDocPos = docLine.from + charPos;
      editorView.dispatch({
        changes: { from: charDocPos, to: charDocPos + 1, insert: newChar },
      });
    };
  }

  /**
   * The edit for a checkbox clicked in reading mode (see `checkboxEdit`).
   *
   * Reading mode has no editor, so we rewrite the file directly via
   * `vault.process`. To find the line we use what Obsidian itself uses for its
   * own toggle: the section the checkbox was rendered in (start line and source
   * file, from the post processor context) plus the checkbox's `data-line`. We
   * used to count rendered checkboxes instead, which picked the wrong line as
   * soon as something rendered differently from the source (callouts, code
   * blocks, embeds, long notes that render lazily).
   */
  private readingViewEdit(checkbox: HTMLInputElement): CheckboxEdit | null {
    const li = checkbox.closest("li.task-list-item");
    const expectedChar = taskCharFromDataTask(li?.getAttribute("data-task") ?? null);
    const dataLine = checkbox.getAttribute("data-line") ?? li?.getAttribute("data-line") ?? null;

    // No section means we can't tell which line was clicked (for example a
    // section rendered before the plugin loaded).
    const section = this.sectionOf(checkbox);
    if (!section) return null;
    // Section info can change after the render (text added above), so we ask for
    // it at click time, as the Obsidian docs recommend, instead of storing a line.
    const info = section.ctx.getSectionInfo(section.el);
    if (!info) return null;
    // A section that is a code block was drawn by a code block processor
    // (Tasks, Dataview). Its data-line is not a line of this file.
    const { lines } = splitLines(info.text);
    const firstLine = lines[info.lineStart];
    if (firstLine === undefined || isCodeFenceLine(firstLine)) return null;
    // data-line counts from the start of the section, so the line must be inside
    // it and hold the status the checkbox showed.
    const line = sourceLineFromDataLine(info.lineStart, dataLine);
    if (line === null || line > info.lineEnd || expectedChar === null) return null;
    const nth = checkboxIndexOnLine(checkbox);
    if (checkboxCharPosIfStatus(lines[line] ?? "", expectedChar, nth) === null) return null;
    const file = this.app.vault.getAbstractFileByPath(section.ctx.sourcePath);
    if (!(file instanceof TFile)) return null;

    // The file can still change before vault.process runs, so the edit checks the
    // line again against the file itself (see transformCheckboxAtLine).
    const click: ReadingViewClick = { line, renderedText: info.text, expectedChar, nth };
    return (transform) => {
      void this.app.vault.process(file, (content) => applyReadingViewClick(content, click, transform));
    };
  }

  /**
   * Finds the rendered section that holds `checkbox`, with the post processor
   * context we recorded for it. We stop at the first preview container, like
   * Obsidian does, so a checkbox inside an embed never resolves to the section
   * of the host note around the embed.
   */
  private sectionOf(checkbox: HTMLElement): { el: HTMLElement; ctx: MarkdownPostProcessorContext } | null {
    for (let el = checkbox.parentElement; el; el = el.parentElement) {
      const ctx = this.sectionContexts.get(el);
      if (ctx) return { el, ctx };
      if (el.classList.contains("markdown-preview-view")) return null;
    }
    return null;
  }
}

/**
 * Tells whether a rendered checkbox was drawn by another plugin from text that
 * is not a task line of this note. Tasks query results have a `data-line`, but
 * it is the index in the query, so we spot those by the code block
 * (`block-language-*`) they are rendered in, wherever that sits. Not by their
 * class: with Tasks on, reading view shows every task of the note with that
 * class too, and with the note's own `data-line`. Otherwise Obsidian puts
 * `data-line` on the task checkboxes it renders, and Dataview's have none. The
 * one exception is Obsidian's own checkbox in a Live Preview line, which has
 * no `data-line` either.
 */
function isDrawnByOtherPlugin(checkbox: HTMLInputElement): boolean {
  const li = checkbox.closest("li");
  if (checkbox.closest('[class*="block-language-"]')) return true;
  // Markdown never puts a list inside a paragraph or inline text. A task list
  // there was rendered by a plugin from its own text, like a Dataview inline
  // query, and its data-line counts from that text, not from the note. We only
  // look up to the preview the task was rendered in: an embedded note is a span
  // in a paragraph of the host note, and its preview holds the note's own lists.
  if (li?.closest("p, span, .markdown-preview-view")?.matches("p, span")) return true;
  if (isLivePreviewLineCheckbox(checkbox)) return false;
  return checkbox.getAttribute("data-line") === null && (li?.getAttribute("data-line") ?? null) === null;
}

/**
 * Tells whether `checkbox` is the one Obsidian draws for a task line in Live
 * Preview. That one sits straight in the editor line. A checkbox in a list item
 * inside a line belongs to a widget drawn in that line instead, like an inline
 * embed or a Dataview inline query.
 */
function isLivePreviewLineCheckbox(checkbox: HTMLElement): boolean {
  return checkbox.closest("li, .cm-line")?.classList.contains("cm-line") ?? false;
}

/**
 * Tells which checkbox of its line `checkbox` is, 0 for the first. Obsidian
 * draws "- [ ] - [ ] a" as a task whose item holds a list with a second task,
 * and gives both the same data-line. So we count the task items around this
 * one that start on the same line. We stop at the edge of the note's own
 * preview: an embed draws a note inside the host's task, and the host's line
 * numbers belong to another file.
 */
function checkboxIndexOnLine(checkbox: HTMLElement): number {
  const item = checkbox.closest("li.task-list-item");
  if (!item) return 0;
  const line = taskDataLine(item);
  const preview = item.closest(".markdown-preview-view");
  let nth = 0;
  let outer = item.parentElement?.closest("li.task-list-item");
  while (outer && outer.closest(".markdown-preview-view") === preview) {
    if (taskDataLine(outer) === line) nth++;
    outer = outer.parentElement?.closest("li.task-list-item");
  }
  return nth;
}

/**
 * The data-line of a task item. Reading view puts it on the li and on its
 * checkbox, a Live Preview callout only on the checkbox. The item's own
 * checkbox comes before any list nested in it, so it is the first one found.
 */
function taskDataLine(item: Element): string | null {
  return item.querySelector(".task-list-item-checkbox")?.getAttribute("data-line") ?? item.getAttribute("data-line");
}

/**
 * Climbs from `el` to the top element of the CodeMirror widget that holds it,
 * the one sitting directly in the editor's content element. Returns `null` if
 * `el` is not inside that content element.
 */
function widgetRootOf(el: HTMLElement, contentDOM: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = el;
  while (cur && cur.parentElement !== contentDOM) cur = cur.parentElement;
  return cur;
}

class CheckboxStatesSettingTab extends PluginSettingTab {
  plugin: CheckboxStatesPlugin;

  // Set by `dragstart` and read by `drop` on cycle rows. Lives on the instance
  // so handlers attached to different rows share a single source of truth.
  private draggedChar: string | null = null;

  // The "reload to apply" note appended to the Statuses section. Held on the
  // instance so inline edits (which don't trigger a full re-render) can toggle
  // its visibility without rebuilding the DOM.
  private dirtyNoteEl: HTMLElement | null = null;

  constructor(app: App, plugin: CheckboxStatesPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /**
   * Shows or hides the reload-required note based on whether the live statuses
   * have diverged from what was registered at plugin load.
   */
  private updateDirtyNote() {
    if (!this.dirtyNoteEl) return;
    this.dirtyNoteEl.toggleClass("cs-hidden", !this.plugin.isStatusesDirty());
  }

  /**
   * Renders the settings UI: a Statuses section (one editable row per status
   * plus an "Add status" button) and a Cycle Order section (draggable rows
   * in cycle order plus an "Add to cycle" dropdown for statuses not yet
   * included).
   */
  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // Statuses section
    containerEl.createEl("h3", { text: "Statuses" });
    for (const status of this.plugin.settings.statuses) {
      this.renderStatusRow(containerEl, status);
    }
    this.renderAddStatusButton(containerEl);
    this.dirtyNoteEl = containerEl.createDiv({
      cls: "cs-info cs-dirty-note",
      text: "Toggle the plugin off and on to re-register statuses your changes.",
    });
    this.updateDirtyNote();

    // Cycle Order section
    containerEl.createEl("h3", { text: "Cycle Order" });
    this.plugin.settings.cycle.forEach((char, idx) => {
      this.renderCycleRow(containerEl, char, idx);
    });
    this.renderAddCycleDropdown(containerEl);
  }

  /**
   * Renders one row in the Statuses list: an editable status character, a
   * theme-styled preview of the rendered checkbox, an editable name, and a
   * delete button.
   *
   * @param containerEl - The element to append the row to.
   * @param status - The status to render.
   */
  private renderStatusRow(containerEl: HTMLElement, status: Status) {
    const row = containerEl.createDiv({ cls: "cs-status-row" });

    const charInput = row.createEl("input", {
      type: "text",
      cls: "cs-status-char",
      attr: { maxlength: "1" },
    });
    charInput.value = status.char;

    // Theme-styled preview of the rendered checkbox. We use the bare input
    // (rather than wrapping in ul/li) because Obsidian's .task-list-item
    // positioning is tuned for a list context and throws off alignment here.
    const previewCheckbox = row.createEl("input", {
      type: "checkbox",
      cls: "task-list-item-checkbox cs-preview-checkbox",
    });
    previewCheckbox.setAttribute("data-task", status.char);
    previewCheckbox.setAttribute("aria-hidden", "true");
    previewCheckbox.tabIndex = -1;
    previewCheckbox.checked = status.char !== " ";

    const updatePreview = (c: string) => {
      previewCheckbox.setAttribute("data-task", c);
      previewCheckbox.checked = c !== " ";
    };

    const validate = () => {
      const v = charInput.value;
      let error: string | null = null;

      if (v.length !== 1) {
        error = "Invalid input: status character must be exactly one character.";
      } else if (this.plugin.settings.statuses.some((s) => s !== status && s.char === v)) {
        error = `Invalid input: Character "${v}" is already used by another status.`;
      }

      if (error) {
        charInput.addClass("cs-invalid");
        setTooltip(charInput, error, { placement: "top" });
      } else {
        charInput.removeClass("cs-invalid");
        setTooltip(charInput, "");
      }
    };

    charInput.addEventListener("input", async () => {
      validate();
      const v = charInput.value;
      if (v.length !== 1) return;

      updatePreview(v);

      // Don't persist a duplicate, but the preview above still reflects what was typed.
      if (this.plugin.settings.statuses.some((s) => s !== status && s.char === v)) return;
      if (v === status.char) return;

      const oldChar = status.char;
      status.char = v;
      this.plugin.settings.cycle = this.plugin.settings.cycle.map((c) => (c === oldChar ? v : c));
      await this.plugin.saveSettings();
      this.updateDirtyNote();
    });

    // Select on focus so the common case (replace the char) is one keystroke.
    // setTimeout defers past click-to-focus so the click doesn't collapse the selection.
    charInput.addEventListener("focus", () => setTimeout(() => charInput.select(), 0));

    const nameInput = row.createEl("input", {
      type: "text",
      cls: "cs-status-name",
      attr: { placeholder: "name" },
    });
    nameInput.value = status.name;
    nameInput.addEventListener("input", async () => {
      status.name = nameInput.value;
      await this.plugin.saveSettings();
      this.updateDirtyNote();
    });

    const trash = row.createDiv({
      cls: "cs-row-action",
      attr: { "aria-label": "Delete status" },
    });
    setIcon(trash, "trash");
    trash.addEventListener("click", async () => {
      const idx = this.plugin.settings.statuses.indexOf(status);
      if (idx === -1) return;
      this.plugin.settings.statuses.splice(idx, 1);
      this.plugin.settings.cycle = this.plugin.settings.cycle.filter((c) => c !== status.char);
      await this.plugin.saveSettings();
      this.display();
    });
  }

  /**
   * Renders the "Add status" button. Adds the first `NEW_STATUS_SUGGESTIONS`
   * entry whose character isn't already in use, falling back to a generic
   * placeholder if every suggestion is taken.
   *
   * @param containerEl - The element to append the button to.
   */
  private renderAddStatusButton(containerEl: HTMLElement) {
    const addStatusRow = containerEl.createDiv({ cls: "cs-add-row" });
    new ButtonComponent(addStatusRow).setButtonText("Add status").onClick(async () => {
      const used = new Set(this.plugin.settings.statuses.map((s) => s.char));
      const suggestion = NEW_STATUS_SUGGESTIONS.find((s) => !used.has(s.char)) ?? { char: "?", name: "New status" };
      this.plugin.settings.statuses.push({ ...suggestion });
      await this.plugin.saveSettings();
      this.display();
    });
  }

  /**
   * Renders one row in the Cycle Order list: a drag handle, the 1-based
   * position number, the status character, a theme-styled preview checkbox,
   * the status name, and a remove button.
   *
   * @param containerEl - The element to append the row to.
   * @param char - The status character occupying this cycle position.
   * @param idx - The 0-based position of this row in the cycle.
   */
  private renderCycleRow(containerEl: HTMLElement, char: string, idx: number) {
    const status = this.plugin.settings.statuses.find((s) => s.char === char);
    const name = status ? status.name : `(missing: ${char})`;

    const row = containerEl.createDiv({ cls: "cs-cycle-row" });
    row.draggable = true;

    const handle = row.createDiv({ cls: "cs-drag-handle" });
    setIcon(handle, "grip-vertical");

    row.createSpan({ cls: "cs-cycle-num", text: `${idx + 1}.` });
    row.createEl("code", { cls: "cs-cycle-char", text: char });

    const cyclePreview = row.createEl("input", {
      type: "checkbox",
      cls: "task-list-item-checkbox cs-preview-checkbox",
    });
    cyclePreview.setAttribute("data-task", char);
    cyclePreview.setAttribute("aria-hidden", "true");
    cyclePreview.tabIndex = -1;
    cyclePreview.checked = char !== " ";

    row.createSpan({ cls: "cs-cycle-name", text: name });

    const trash = row.createDiv({
      cls: "cs-row-action",
      attr: { "aria-label": "Remove from cycle" },
    });
    setIcon(trash, "trash");
    trash.addEventListener("click", async () => {
      const i = this.plugin.settings.cycle.indexOf(char);
      if (i === -1) return;
      this.plugin.settings.cycle.splice(i, 1);
      await this.plugin.saveSettings();
      this.display();
    });

    this.attachCycleRowDragHandlers(row, containerEl, char);
  }

  /**
   * Wires drag-and-drop handlers to a cycle row so the cycle can be reordered.
   * Drag state is tracked on the instance via `draggedChar` so the row being
   * dragged (`dragstart`) and the row being dropped on (`drop`) can communicate.
   *
   * @param row - The cycle row element to attach handlers to.
   * @param containerEl - The cycle list container, used to clear drag-over highlights.
   * @param char - The status character this row represents.
   */
  private attachCycleRowDragHandlers(row: HTMLElement, containerEl: HTMLElement, char: string) {
    row.addEventListener("dragstart", (event) => {
      this.draggedChar = char;
      row.addClass("cs-dragging");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", char);
      }
    });

    row.addEventListener("dragend", () => {
      row.removeClass("cs-dragging");
      containerEl.querySelectorAll(".cs-cycle-row").forEach((r) => {
        r.removeClass("cs-drag-over-top");
        r.removeClass("cs-drag-over-bottom");
      });
      this.draggedChar = null;
    });

    row.addEventListener("dragover", (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      if (this.draggedChar === null || this.draggedChar === char) return;
      row.removeClass("cs-drag-over-top");
      row.removeClass("cs-drag-over-bottom");
      // Drop above or below the target depending on which half of the row the cursor is in.
      const rect = row.getBoundingClientRect();
      const before = event.clientY < rect.top + rect.height / 2;
      row.addClass(before ? "cs-drag-over-top" : "cs-drag-over-bottom");
    });

    row.addEventListener("dragleave", () => {
      row.removeClass("cs-drag-over-top");
      row.removeClass("cs-drag-over-bottom");
    });

    row.addEventListener("drop", async (event) => {
      event.preventDefault();
      const fromChar = this.draggedChar;
      const before = row.hasClass("cs-drag-over-top");
      row.removeClass("cs-drag-over-top");
      row.removeClass("cs-drag-over-bottom");
      if (fromChar === null || fromChar === char) return;

      const arr = this.plugin.settings.cycle;
      const fromIdx = arr.indexOf(fromChar);
      const targetIdx = arr.indexOf(char);
      if (fromIdx === -1 || targetIdx === -1) return;

      // Remove first, then recompute the target index since removing may shift it.
      arr.splice(fromIdx, 1);
      let toIdx = arr.indexOf(char);
      if (toIdx === -1) toIdx = targetIdx;
      if (!before) toIdx += 1;
      arr.splice(toIdx, 0, fromChar);

      await this.plugin.saveSettings();
      this.display();
    });
  }

  /**
   * Renders the "Add to cycle" dropdown for any statuses not yet in the cycle.
   * No-op if every status is already in the cycle.
   *
   * @param containerEl - The element to append the dropdown to.
   */
  private renderAddCycleDropdown(containerEl: HTMLElement) {
    const notInCycle = this.plugin.settings.statuses.filter((s) => !this.plugin.settings.cycle.includes(s.char));
    if (notInCycle.length === 0) return;

    const addCycleRow = containerEl.createDiv({ cls: "cs-add-row" });
    const dropdown = new DropdownComponent(addCycleRow);

    dropdown.addOption("", "— Add to cycle —");
    for (const s of notInCycle) {
      dropdown.addOption(s.char, `${charLabel(s.char)} ${s.name}`);
    }

    dropdown.setValue("");

    dropdown.onChange(async (v) => {
      if (!v) return;
      this.plugin.settings.cycle.push(v);
      await this.plugin.saveSettings();
      this.display();
    });
  }
}
