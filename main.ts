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

// The leading (?:\s*>)* lets tasks inside blockquotes and callouts match too,
// e.g. "> - [ ] a" or ">> - [ ] a". It sits inside group 1, so group 2 is still
// the status character and setLineCheckboxStatus keeps the prefix as it was.
export const CHECKBOX_LINE_REGEX = /^((?:\s*>)*\s*(?:[-*+]|\d+\.)\s+\[)(.)(\].*)$/;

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
 * @param line - The line of text to inspect.
 * @returns The character index, or `null` if the line is not a checkbox.
 */
export function getLineCheckboxStatusCharPos(line: string): number | null {
  const matches = line.match(CHECKBOX_LINE_REGEX);
  return matches ? matches[1].length : null;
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

// Splits a line into its blockquote prefix ("> ", also nested and inside callouts),
// the spaces after it, any list markers ("- ", "1. ", "- - ") and the rest.
const BLOCK_PREFIX_REGEX = /^((?:[ \t]{0,3}>[ ]?)*)( *)((?:(?:[-*+]|\d{1,9}[.)]) +)*)(.*)$/;
const FENCE_REGEX = /^(`{3,}|~{3,})(.*)$/;

interface BlockLine {
  /** How many blockquote levels the line is in (count of ">"). */
  depth: number;
  /** Spaces before the text, after the blockquote prefix. */
  indent: number;
  /** Column where the list item content starts, or `null` when the line has no list marker. */
  listContent: number | null;
  /** The text after the prefix, the spaces and the list markers. */
  body: string;
}

function parseBlockLine(line: string): BlockLine {
  const m = line.match(BLOCK_PREFIX_REGEX) as RegExpMatchArray;
  const depth = (m[1].match(/>/g) ?? []).length;
  const indent = m[2].length;
  return { depth, indent, listContent: m[3] ? indent + m[3].length : null, body: m[4] };
}

/**
 * Returns the fence characters when `body` opens a fenced code block, or `null`.
 * A backtick fence can't have a backtick in its info string, so "```foo```" is
 * inline code in a paragraph, not a fence.
 */
function fenceOpener(body: string): string | null {
  const m = body.match(FENCE_REGEX);
  if (!m) return null;
  if (m[1][0] === "`" && m[2].includes("`")) return null;
  return m[1];
}

/**
 * Tells whether `line` is the opening line of a fenced code block at the top of
 * a block (also inside a blockquote). Obsidian never renders task checkboxes
 * from a fenced block itself, so a checkbox in a section that starts with a fence
 * was drawn by a code block processor of another plugin (Tasks, Dataview).
 */
export function isCodeFenceLine(line: string): boolean {
  const l = parseBlockLine(line);
  return l.listContent === null && l.indent <= 3 && fenceOpener(l.body) !== null;
}

/**
 * Returns the indexes of the lines that reading view shows as checkboxes, in
 * source order. Checkbox-looking lines inside YAML frontmatter or a fenced code
 * block are not rendered as checkboxes, so counting them would shift every
 * checkbox after them onto the wrong line.
 *
 * This is not a full Markdown parser. It follows the CommonMark fence rules that
 * shift the count in real notes: fences on a list item line, fences inside
 * blockquotes, the 3-space indent limit and the backtick info string rule.
 *
 * @param lines - The file split into lines, without line endings.
 * @returns The line indexes, in order.
 */
export function checkboxLinesShownInReadingView(lines: string[]): number[] {
  const shown: number[] = [];
  let i = 0;

  // Frontmatter only exists when "---" is the very first line and another "---"
  // closes it. Otherwise Obsidian renders that "---" as a horizontal rule.
  if (lines.length > 0 && lines[0].trimEnd() === "---") {
    const close = lines.findIndex((l, idx) => idx > 0 && l.trimEnd() === "---");
    if (close !== -1) i = close + 1;
  }

  // The list item we are in, so we know how far a fence inside it may be indented.
  let list: { depth: number; content: number } | null = null;
  // The open fence: its characters, the blockquote depth and the column its
  // container (list item or document) starts at.
  let fence: { chars: string; depth: number; base: number } | null = null;

  for (; i < lines.length; i++) {
    const l = parseBlockLine(lines[i]);
    const blank = l.listContent === null && l.body.trim() === "";

    if (fence) {
      // A fence inside a blockquote or list item ends together with it. Fenced
      // code has no lazy lines, so a line with fewer ">" ends the blockquote, and
      // a non-blank line indented less than the item ends the list item.
      const containerEnded = l.depth < fence.depth || (!blank && l.indent < fence.base);
      if (!containerEnded) {
        // Only a fence line at the same blockquote depth closes the block, with
        // the same character, at least as many of them and nothing after them.
        // "> ```" does not close a top-level block, and "``` text" closes nothing.
        const closer = l.body.match(FENCE_REGEX);
        if (
          l.depth === fence.depth &&
          l.listContent === null &&
          l.indent - fence.base <= 3 &&
          closer &&
          closer[1][0] === fence.chars[0] &&
          closer[1].length >= fence.chars.length &&
          closer[2].trim() === ""
        ) {
          fence = null;
        }
        continue;
      }
      // The container ended, so this line is outside the block: handle it below.
      fence = null;
    }

    if (l.listContent !== null) {
      list = { depth: l.depth, content: l.listContent };
    } else if (!blank && list && (l.depth !== list.depth || l.indent < list.content)) {
      list = null;
    }

    const opener = fenceOpener(l.body);
    if (opener) {
      // A fence right after a list marker belongs to that list item. Otherwise it
      // belongs to the list item we are in, if it is indented that far. More than
      // 3 spaces past its container makes it indented code, not a fence.
      let base = 0;
      if (l.listContent !== null) base = l.listContent;
      else if (list && list.depth === l.depth && l.indent >= list.content) base = list.content;
      if (l.listContent !== null || l.indent - base <= 3) {
        fence = { chars: opener, depth: l.depth, base };
        continue;
      }
    }

    if (getLineCheckboxStatusCharPos(lines[i]) !== null) shown.push(i);
  }
  return shown;
}

/**
 * Returns the position of the status character when `line` is a checkbox whose
 * status is `expectedChar`, or `null` otherwise. With `expectedChar` null any
 * checkbox line is accepted.
 */
function checkboxCharPosIfStatus(line: string, expectedChar: string | null): number | null {
  const pos = getLineCheckboxStatusCharPos(line);
  if (pos === null) return null;
  if (expectedChar !== null && line[pos] !== expectedChar) return null;
  return pos;
}

/**
 * Replaces the status character at `lines[lineIdx][pos]` with `transform` of it
 * and joins the file back. Every other line and every line ending stays exactly
 * as it was, so a file that mixes endings only changes by this one character.
 */
function transformCharAt(
  lines: string[],
  endings: string[],
  lineIdx: number,
  pos: number,
  transform: (cur: string) => string,
): string {
  const line = lines[lineIdx];
  const newChar = transform(line[pos]);
  lines[lineIdx] = line.slice(0, pos) + newChar + line.slice(pos + 1);
  return joinLines(lines, endings);
}

/**
 * Applies `transform` to the status character of the `checkboxIdx`-th checkbox
 * that reading view shows (0-indexed, in source order) in `content`. Lines in
 * frontmatter and fenced code are not counted, blockquote and callout tasks are.
 * Works with LF, CRLF and lone CR line endings and keeps every line's ending.
 *
 * This is the fallback for when we can't map a click to an exact line. Counting
 * is fragile, so when we know the rendered status we also check it: if the
 * counted line holds a different status we leave the file alone.
 *
 * @param content - The full file text.
 * @param checkboxIdx - Index of the target checkbox among the rendered checkboxes.
 * @param transform - Maps the current status character to the new one.
 * @param expectedChar - The status the clicked checkbox showed, or `null` if unknown.
 * @returns The updated file text, or `content` unchanged if there is no such
 *   checkbox, its status doesn't match, or the transform keeps the same character.
 */
export function transformNthCheckboxInContent(
  content: string,
  checkboxIdx: number,
  transform: (cur: string) => string,
  expectedChar: string | null = null,
): string {
  // Splitting on "\n" alone left a "\r" on every CRLF line and kept a lone-CR
  // file as one big line. The checkbox regex ends in `.*$` and `.` doesn't match
  // "\r", so nothing matched and a click in reading view silently did nothing.
  const { lines, endings } = splitLines(content);
  const lineIdx = checkboxLinesShownInReadingView(lines)[checkboxIdx];
  if (lineIdx === undefined) return content;
  const pos = checkboxCharPosIfStatus(lines[lineIdx], expectedChar);
  if (pos === null) return content;
  return transformCharAt(lines, endings, lineIdx, pos, transform);
}

/**
 * Applies `transform` to the checkbox on line `lineIdx` (0-based) of `content`,
 * but only after checking that this really is the line that was clicked: it must
 * be a checkbox with the status reading view showed (`expectedChar`), and when
 * we have the text reading view rendered from, that text must be the whole file
 * as it is now. Comparing just the one line is not enough: a heading embed
 * renders an excerpt and counts lines from it, and a note often has the same
 * task under several headings, so the line can match while being the wrong one.
 * The whole-text check also catches a render that is older than the file.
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
): string | null {
  const { lines, endings } = splitLines(content);
  if (lineIdx < 0 || lineIdx >= lines.length) return null;
  if (renderedText !== null && splitLines(renderedText).lines.join("\n") !== lines.join("\n")) return null;
  const pos = checkboxCharPosIfStatus(lines[lineIdx], expectedChar);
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
  /** Index among the note's rendered checkboxes, or `null` when counting is not safe (embeds, or we have a line). */
  fallbackIndex: number | null;
}

/**
 * Works out the new file text for a checkbox clicked in reading view. When we
 * have an exact line we use it only if it passes the checks in
 * `transformCheckboxAtLine`, and otherwise we do nothing. We don't count in that
 * case: a failed check means the render is stale or is an excerpt, and the DOM
 * index comes from that same render, so counting would edit the wrong task (most
 * tasks share the blank status, so the status check can't catch it). We only
 * count when there is no line at all. Doing nothing beats editing the wrong line.
 */
export function applyReadingViewClick(
  content: string,
  click: ReadingViewClick,
  transform: (cur: string) => string,
): string {
  if (click.line !== null) {
    if (click.expectedChar === null) return content;
    const exact = transformCheckboxAtLine(content, click.line, click.expectedChar, transform, click.renderedText);
    return exact ?? content;
  }
  if (click.fallbackIndex === null) return content;
  return transformNthCheckboxInContent(content, click.fallbackIndex, transform, click.expectedChar);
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

    // Add a context menu with state-switch options when user right-clicks directly on a checkbox widget.
    // Necessary because right-click on a checkbox widget doesn't trigger `editor-menu`.
    this.registerDomEvent(document, "contextmenu", this.onCheckboxContextmenu.bind(this), { capture: true });

    // Intercept native checkbox toggle. Obsidian wires its handler on
    // `mousedown` for live-preview widgets, so `click` is too late for the
    // source change — but we still need to suppress `click` to avoid the
    // browser briefly flipping the checkbox visual before CodeMirror redraws.
    this.registerDomEvent(document, "mousedown", this.onCheckboxMousedown.bind(this), { capture: true });
    this.registerDomEvent(document, "click", this.onCheckboxClickSuppress.bind(this), { capture: true });

    // Reading view only tells a post processor which file a section comes from
    // and where it starts. We record that so a click maps to the exact line.
    this.registerMarkdownPostProcessor((el, ctx) => {
      this.sectionContexts.set(el, ctx);
    });

    this.addSettingTab(new CheckboxStatesSettingTab(this.app, this));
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
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return null;
    if (!target.classList.contains("task-list-item-checkbox")) return null;
    // Checkboxes in a normal live preview line are Obsidian's own. Anywhere else
    // we leave other plugins' checkboxes alone, so their own click handler runs
    // and toggles the task in the right file.
    if (!target.closest(".cm-line") && isDrawnByOtherPlugin(target)) return null;
    return target;
  }

  /**
   * Applies `transform` to the source character backing the given checkbox
   * widget, dispatching to the appropriate handler for live-preview vs. reading mode.
   */
  private applyAtCheckbox(checkbox: HTMLInputElement, transform: (cur: string) => string) {
    const view = this.viewFromElement(checkbox);
    if (!view) return;
    if (view.getMode() === "source") {
      this.applyAtCheckboxInLivePreviewMode(view, checkbox, transform);
    } else {
      this.applyAtCheckboxInReadingMode(view, checkbox, transform);
    }
  }

  /**
   * Intercepts left-click on a checkbox widget and cycles its status forward,
   * suppressing Obsidian's default toggle.
   */
  onCheckboxMousedown(event: MouseEvent) {
    if (event.button !== 0) return;
    const target = this.checkboxFromEvent(event);
    if (!target) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.applyAtCheckbox(target, this.cycleTransform(CycleDirection.Next));
  }

  /**
   * Suppresses the `click` event that follows our intercepted `mousedown` so the
   * browser doesn't briefly flip the checkbox visual before CodeMirror redraws.
   */
  onCheckboxClickSuppress(event: MouseEvent) {
    if (event.button !== 0) return;
    const target = this.checkboxFromEvent(event);
    if (!target) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  /**
   * Shows a status-picker context menu when the user right-clicks a checkbox widget.
   */
  onCheckboxContextmenu(event: MouseEvent) {
    const target = this.checkboxFromEvent(event);
    if (!target) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    const menu = new Menu();
    this.addStatusMenuItems(menu, (char) => this.applyAtCheckbox(target, () => char));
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
   * Applies `transform` to the source character backing a checkbox widget in
   * live-preview mode.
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
  private applyAtCheckboxInLivePreviewMode(
    view: MarkdownView,
    checkbox: HTMLInputElement,
    transform: (cur: string) => string,
  ) {
    // @ts-expect-error - cm (CodeMirror) is not in the public type definitions
    const editorView = view.editor.cm as EditorView;
    const doc = editorView.state.doc;

    // 1-based CodeMirror line of the task, and the status we expect to find there.
    let lineNumber: number;
    let expectedChar: string | null = null;

    if (checkbox.closest(".cm-line")) {
      // A task in a normal line: posAtDOM lands on that line.
      try {
        lineNumber = doc.lineAt(editorView.posAtDOM(checkbox)).number;
      } catch {
        return;
      }
    } else {
      // A task in a rendered block, like a callout. The whole callout is one
      // widget, so posAtDOM only tells us where the widget starts. Obsidian puts
      // the task's line relative to that start in data-line, and its status in
      // data-task, so we add the two up and check the status before editing.
      // An embedded note is a widget too, but its tasks live in another file.
      if (checkbox.closest(".markdown-embed, .internal-embed")) return;
      const block = widgetRootOf(checkbox, editorView.contentDOM);
      if (!block) return;
      let blockStartLine: number;
      try {
        blockStartLine = doc.lineAt(editorView.posAtDOM(block, 0)).number - 1;
      } catch {
        return;
      }
      // A code block widget is another plugin's output (a Tasks or Dataview query),
      // its data-line is not a line of this file.
      if (isCodeFenceLine(doc.line(blockStartLine + 1).text)) return;
      const line = sourceLineFromDataLine(blockStartLine, checkbox.getAttribute("data-line"));
      expectedChar = taskCharFromDataTask(checkbox.closest("li.task-list-item")?.getAttribute("data-task") ?? null);
      if (line === null || expectedChar === null || line >= doc.lines) return;
      lineNumber = line + 1;
    }

    const docLine = doc.line(lineNumber);
    const charPos = checkboxCharPosIfStatus(docLine.text, expectedChar);
    if (charPos === null) return;

    const currentChar = docLine.text[charPos];
    const newChar = transform(currentChar);
    if (newChar === currentChar) return;

    const charDocPos = docLine.from + charPos;
    editorView.dispatch({
      changes: { from: charDocPos, to: charDocPos + 1, insert: newChar },
    });
  }

  /**
   * Applies `transform` to a checkbox clicked in reading mode.
   *
   * Reading mode has no editor, so we rewrite the file directly via
   * `vault.process`. To find the line we use what Obsidian itself uses for its
   * own toggle: the section the checkbox was rendered in (start line and source
   * file, from the post processor context) plus the checkbox's `data-line`. We
   * used to count rendered checkboxes instead, which picked the wrong line as
   * soon as something rendered differently from the source (callouts, code
   * blocks, embeds, long notes that render lazily). Counting is now only the
   * fallback, and never for a checkbox inside an embed.
   */
  private applyAtCheckboxInReadingMode(
    view: MarkdownView,
    checkbox: HTMLInputElement,
    transform: (cur: string) => string,
  ) {
    const li = checkbox.closest("li.task-list-item");
    const expectedChar = taskCharFromDataTask(li?.getAttribute("data-task") ?? null);
    const dataLine = checkbox.getAttribute("data-line") ?? li?.getAttribute("data-line") ?? null;

    let file: TFile | null = null;
    let line: number | null = null;
    let renderedText: string | null = null;

    const section = this.sectionOf(checkbox);
    // Section info can change after the render (text added above), so we ask for
    // it at click time, as the Obsidian docs recommend, instead of storing a line.
    const info = section ? section.ctx.getSectionInfo(section.el) : null;
    if (section && info) {
      // A section that starts with a code fence was drawn by a code block
      // processor (Tasks, Dataview). Its data-line is not a line of this file.
      const firstLine = splitLines(info.text).lines[info.lineStart];
      if (firstLine === undefined || isCodeFenceLine(firstLine)) return;
      const sourceFile = this.app.vault.getAbstractFileByPath(section.ctx.sourcePath);
      if (!(sourceFile instanceof TFile)) return;
      file = sourceFile;
      line = sourceLineFromDataLine(info.lineStart, dataLine);
      renderedText = info.text;
    }

    // We only count when there is no section mapping at all, for example for
    // sections rendered before the plugin loaded. If we have a mapping and it
    // failed its checks, the render is stale or an excerpt and the count would be
    // just as wrong. Counting also only makes sense for the note this view shows:
    // a checkbox inside an embed belongs to another file, so we leave it alone.
    let fallbackIndex: number | null = null;
    const insideEmbed = checkbox.closest(".markdown-embed, .internal-embed") !== null;
    if (!info && !insideEmbed && view.file && dataLine !== null) {
      file = view.file;
      fallbackIndex = this.renderedCheckboxIndex(checkbox);
    }
    if (!file) return;

    const click: ReadingViewClick = { line, renderedText, expectedChar, fallbackIndex };
    void this.app.vault.process(file, (content) => applyReadingViewClick(content, click, transform));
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

  /**
   * Returns the index of `checkbox` among the checkboxes rendered for the note
   * itself, leaving out the ones inside embeds (they are not in this file).
   * Only used as a fallback; see `transformNthCheckboxInContent`.
   */
  private renderedCheckboxIndex(checkbox: HTMLInputElement): number | null {
    const container = checkbox.closest(".markdown-preview-view, .markdown-reading-view");
    if (!container) return null;
    // Other plugins' checkboxes are not lines of this file, so they must not shift the count.
    const own = Array.from(container.querySelectorAll<HTMLInputElement>("input.task-list-item-checkbox")).filter(
      (el) => el.closest(".markdown-embed, .internal-embed") === null && !isDrawnByOtherPlugin(el),
    );
    const idx = own.indexOf(checkbox);
    return idx === -1 ? null : idx;
  }
}

/**
 * Tells whether a rendered checkbox was drawn by another plugin rather than by
 * Obsidian from a task line. Obsidian puts `data-line` on its task checkboxes.
 * Dataview's have none. Tasks query results do have one, but it is the index in
 * the query, so we spot those by their class and by the code block section
 * (`block-language-*`) they are rendered in.
 */
function isDrawnByOtherPlugin(checkbox: HTMLInputElement): boolean {
  const li = checkbox.closest("li");
  if (li?.classList.contains("plugin-tasks-list-item")) return true;
  if (checkbox.closest('[class*="block-language-"]')) return true;
  return checkbox.getAttribute("data-line") === null && (li?.getAttribute("data-line") ?? null) === null;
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
