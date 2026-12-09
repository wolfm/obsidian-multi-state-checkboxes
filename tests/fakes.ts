import { Text } from "@codemirror/state";
import { afterAll, beforeAll } from "vitest";
import CheckboxStatesPlugin from "../main";
// The same module main.ts gets for "obsidian" (see vitest.config.ts), so
// instanceof checks in main.ts see these classes.
import { MarkdownView, Menu, TFile } from "./stubs/obsidian";

// The tests run without a browser, so we build tiny fake elements that only have
// what the plugin reads: parentElement, closest(), querySelector(),
// getAttribute() and classList. closest() and querySelector() understand the
// selectors main.ts uses: "tag", ".class", "tag.class" and '[class*="part"]',
// several of them joined by commas.

export class FakeElement {
  readonly children: FakeElement[] = [];

  constructor(
    readonly tag: string,
    readonly classes: string[],
    readonly attrs: Record<string, string>,
    readonly parentElement: FakeElement | null,
  ) {
    parentElement?.children.push(this);
  }

  readonly classList = { contains: (c: string) => this.classes.includes(c) };

  /**
   * Obsidian adds instanceOf() to every node: an instanceof that also works for
   * the nodes of a popout window, which are made from that window's classes.
   * The plugin only asks it about HTMLInputElement.
   */
  instanceOf(): boolean {
    return this.tag === "input";
  }

  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }

  matches(selector: string): boolean {
    return selector.split(",").some((s) => {
      s = s.trim();
      const partOfClass = s.match(/^\[class\*="(.+)"\]$/);
      if (partOfClass) return this.classes.some((c) => c.includes(partOfClass[1]));
      const [tag, ...classes] = s.split(".");
      return (tag === "" || tag === this.tag) && classes.every((c) => this.classes.includes(c));
    });
  }

  closest(selector: string): FakeElement | null {
    for (let el: FakeElement | null = this; el; el = el.parentElement) if (el.matches(selector)) return el;
    return null;
  }

  /** The first element below this one that matches, in document order. */
  querySelector(selector: string): FakeElement | null {
    for (const child of this.children) {
      const found = child.matches(selector) ? child : child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
}

export function el(
  tag: string,
  classes: string[],
  attrs: Record<string, string> = {},
  parent: FakeElement | null = null,
): FakeElement {
  return new FakeElement(tag, classes, attrs, parent);
}

/** A task as Obsidian renders it: an li with data-line and data-task, and the checkbox in it. */
export function task(parent: FakeElement, dataLine: string, dataTask: string, liClasses: string[] = []): FakeElement {
  const li = el("li", ["task-list-item", ...liClasses], { "data-line": dataLine, "data-task": dataTask }, parent);
  return el("input", ["task-list-item-checkbox"], { "data-line": dataLine }, li);
}

/**
 * A task as Obsidian renders it in a Live Preview callout: only the checkbox
 * has data-line, its li has data-task and no data-line.
 */
export function calloutTask(parent: FakeElement, dataLine: string, dataTask: string): FakeElement {
  const li = el("li", ["task-list-item"], { "data-task": dataTask }, parent);
  return el("input", ["task-list-item-checkbox"], { "data-line": dataLine }, li);
}

/**
 * The plugin names HTMLInputElement, which Node does not have, so while these
 * tests run our fake element plays that role.
 */
export function useFakeInputElement() {
  const globals = globalThis as unknown as Record<string, unknown>;
  beforeAll(() => {
    globals.HTMLInputElement = FakeElement;
  });
  afterAll(() => {
    delete globals.HTMLInputElement;
  });
}

/** A mouse event that records whether a handler blocked it. */
export class FakeEvent {
  prevented = false;
  stopped = false;
  constructor(
    readonly target: FakeElement,
    readonly button = 0,
    // The click count. A click from the keyboard or from code has 0.
    readonly detail = 1,
    readonly ctrlKey = false,
  ) {}
  preventDefault() {
    this.prevented = true;
  }
  stopImmediatePropagation() {
    this.stopped = true;
  }
}

type Handler = (event: MouseEvent) => void;

/**
 * A plugin with just enough of the app for the click handlers. `view` is the
 * Markdown view that holds every checkbox, or null when no view holds them (a
 * hover popover, a canvas card). `files` is the vault: path to file text.
 */
function fakePlugin(view: MarkdownView | null, files: Map<string, string>): CheckboxStatesPlugin {
  const plugin = Object.create(CheckboxStatesPlugin.prototype) as CheckboxStatesPlugin;
  return Object.assign(plugin, {
    settings: { statuses: [{ char: "x", name: "Complete" }], cycle: [" ", "/", "x"] },
    sectionContexts: new WeakMap(),
    app: {
      workspace: {
        iterateAllLeaves: (visit: (leaf: { view: MarkdownView }) => void) => {
          if (view) visit({ view });
        },
      },
      vault: {
        getAbstractFileByPath: (path: string) => (files.has(path) ? Object.assign(new TFile(), { path }) : null),
        // The real one is async. This one runs `fn` at once, so a test can read
        // the file right after the click.
        process: async (file: { path: string }, fn: (content: string) => string) => {
          const out = fn(files.get(file.path) ?? "");
          files.set(file.path, out);
          return out;
        },
      },
    },
  });
}

function fakeView(mode: "source" | "preview", editorView: unknown = null): MarkdownView {
  return Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
    containerEl: { contains: () => true },
    getMode: () => mode,
    editor: { cm: editorView },
  });
}

/**
 * Presses the left button on `checkbox` the way a user does: mousedown, then
 * click. Returns "handled" when the plugin blocked both events (it handles the
 * click), "left alone" when it blocked neither (Obsidian or the plugin that drew
 * the checkbox handles it), and says which one it blocked otherwise.
 * `clickTarget` is where the click lands, when the view was drawn again between
 * the mousedown and the click. `ctrlKey` holds Ctrl down, as on Windows and
 * Linux, where a Ctrl+click is still a click.
 */
export function press(
  plugin: CheckboxStatesPlugin,
  checkbox: FakeElement,
  clickTarget = checkbox,
  { ctrlKey = false } = {},
): string {
  const handlers = plugin as unknown as { onCheckboxMousedown: Handler; onCheckboxClickSuppress: Handler };
  const mousedown = new FakeEvent(checkbox, 0, 1, ctrlKey);
  const click = new FakeEvent(clickTarget, 0, 1, ctrlKey);
  handlers.onCheckboxMousedown.call(plugin, mousedown as unknown as MouseEvent);
  handlers.onCheckboxClickSuppress.call(plugin, click as unknown as MouseEvent);
  const blocked = (e: FakeEvent) => e.prevented && e.stopped;
  if (blocked(mousedown) && blocked(click)) return "handled";
  if (!mousedown.prevented && !mousedown.stopped && !click.prevented && !click.stopped) return "left alone";
  return `mousedown blocked: ${blocked(mousedown)}, click blocked: ${blocked(click)}`;
}

/** Sends a click with no mousedown before it, as the keyboard does. Returns whether the plugin blocked it. */
export function keyboardClick(plugin: CheckboxStatesPlugin, checkbox: FakeElement): boolean {
  const click = new FakeEvent(checkbox, 0, 0);
  (plugin as unknown as { onCheckboxClickSuppress: Handler }).onCheckboxClickSuppress.call(
    plugin,
    click as unknown as MouseEvent,
  );
  return click.prevented || click.stopped;
}

/**
 * Presses the left button on the edge of `label`, the label Live Preview puts
 * around `checkbox`, where the checkbox does not cover it. The mousedown and the
 * click land on the label, and the browser then passes the click on to the
 * checkbox. Returns whether the plugin blocked that passed-on click.
 */
export function labelPress(plugin: CheckboxStatesPlugin, label: FakeElement, checkbox: FakeElement): boolean {
  const handlers = plugin as unknown as { onCheckboxMousedown: Handler; onCheckboxClickSuppress: Handler };
  handlers.onCheckboxMousedown.call(plugin, new FakeEvent(label) as unknown as MouseEvent);
  handlers.onCheckboxClickSuppress.call(plugin, new FakeEvent(label) as unknown as MouseEvent);
  const passedOn = new FakeEvent(checkbox);
  handlers.onCheckboxClickSuppress.call(plugin, passedOn as unknown as MouseEvent);
  return passedOn.prevented || passedOn.stopped;
}

/**
 * Ctrl+clicks `checkbox` on a Mac, where that is a right-click: the browser
 * sends a mousedown with the left button and Ctrl held, then a contextmenu, and
 * no click. Returns what `rightClick` returns.
 */
export function macCtrlClick(plugin: CheckboxStatesPlugin, checkbox: FakeElement) {
  const handlers = plugin as unknown as { onCheckboxMousedown: Handler };
  handlers.onCheckboxMousedown.call(plugin, new FakeEvent(checkbox, 0, 1, true) as unknown as MouseEvent);
  return rightClick(plugin, checkbox);
}

/**
 * Right-clicks `checkbox`. Returns whether the plugin blocked the event (so the
 * browser shows no menu of its own) and the item titles of the menu it showed.
 * `pick` picks the item whose title has `text`.
 */
export function rightClick(plugin: CheckboxStatesPlugin, checkbox: FakeElement) {
  Menu.shown = null;
  const event = new FakeEvent(checkbox, 2);
  (plugin as unknown as { onCheckboxContextmenu: Handler }).onCheckboxContextmenu.call(
    plugin,
    event as unknown as MouseEvent,
  );
  const menu = Menu.shown as Menu | null;
  return {
    blocked: event.prevented || event.stopped,
    items: menu ? menu.items.map((i) => i.title) : null,
    pick: (text: string) => menu?.items.find((i) => i.title.includes(text))?.pick(),
  };
}

/**
 * Live Preview of `source`. `posOf` plays CodeMirror's posAtDOM: it gives the
 * document position of a node. Add the rendered lines and widgets under
 * `contentDOM`. `inView: false` puts the editor outside any Markdown view, like
 * a canvas card.
 */
export function livePreview(source: string, posOf: (node: FakeElement) => number, { inView = true } = {}) {
  let doc = Text.of(source.split("\n"));
  const contentDOM = el("div", ["cm-content"]);
  const editorView = {
    get state() {
      return { doc };
    },
    contentDOM,
    posAtDOM: (node: FakeElement) => posOf(node),
    dispatch: (tr: { changes: { from: number; to: number; insert: string } }) => {
      doc = doc.replace(tr.changes.from, tr.changes.to, Text.of([tr.changes.insert]));
    },
  };
  const plugin = fakePlugin(inView ? fakeView("source", editorView) : null, new Map());
  return {
    plugin,
    contentDOM,
    text: () => doc.toString(),
    press: (checkbox: FakeElement, clickTarget = checkbox, options = {}) =>
      press(plugin, checkbox, clickTarget, options),
    macCtrlClick: (checkbox: FakeElement) => macCtrlClick(plugin, checkbox),
    labelPress: (label: FakeElement, checkbox: FakeElement) => labelPress(plugin, label, checkbox),
    keyboardClick: (checkbox: FakeElement) => keyboardClick(plugin, checkbox),
    rightClick: (checkbox: FakeElement) => rightClick(plugin, checkbox),
  };
}

const NOTE = "note.md";

/**
 * Reading view of a note holding `content`. `inView: false` puts it outside any
 * Markdown view, like a hover popover. Add sections with `section()` and tasks
 * in them with `task()`.
 */
export function readingView(content: string, { inView = true } = {}) {
  const files = new Map([[NOTE, content]]);
  const plugin = fakePlugin(inView ? fakeView("preview") : null, files);
  const sectionContexts = (plugin as unknown as { sectionContexts: WeakMap<FakeElement, unknown> }).sectionContexts;
  const root = el("div", ["markdown-preview-view"]);
  return {
    plugin,
    root,
    text: () => files.get(NOTE),
    /**
     * Adds a rendered section of the note covering lines `lineStart` to
     * `lineEnd`, as the post processor records it. `text` is the text it was
     * rendered from: the whole note unless given.
     */
    section(lineStart: number, lineEnd: number, { text = content, parent = root } = {}) {
      const sectionEl = el("div", ["el-ul"], {}, parent);
      sectionContexts.set(sectionEl, { sourcePath: NOTE, getSectionInfo: () => ({ text, lineStart, lineEnd }) });
      return sectionEl;
    },
    press: (checkbox: FakeElement, clickTarget = checkbox) => press(plugin, checkbox, clickTarget),
    macCtrlClick: (checkbox: FakeElement) => macCtrlClick(plugin, checkbox),
    rightClick: (checkbox: FakeElement) => rightClick(plugin, checkbox),
    keyboardClick: (checkbox: FakeElement) => keyboardClick(plugin, checkbox),
  };
}
