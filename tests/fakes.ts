import { Text } from "@codemirror/state";
import { afterAll, beforeAll } from "vitest";
import CheckboxStatesPlugin from "../main";
// The same module main.ts gets for "obsidian" (see vitest.config.ts), so
// instanceof checks in main.ts see these classes.
import { MarkdownView, TFile } from "./stubs/obsidian";

// The tests run without a browser, so we build tiny fake elements that only have
// what the plugin reads: parentElement, closest(), getAttribute() and classList.
// closest() understands the selectors main.ts uses: "tag", ".class", "tag.class"
// and '[class*="part"]', several of them joined by commas.

export class FakeElement {
  constructor(
    readonly tag: string,
    readonly classes: string[],
    readonly attrs: Record<string, string>,
    readonly parentElement: FakeElement | null,
  ) {}

  readonly classList = { contains: (c: string) => this.classes.includes(c) };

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
 * The plugin checks `target instanceof HTMLInputElement`. Node has none, so
 * while these tests run our fake element plays that role.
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
 */
export function press(plugin: CheckboxStatesPlugin, checkbox: FakeElement): string {
  const handlers = plugin as unknown as { onCheckboxMousedown: Handler; onCheckboxClickSuppress: Handler };
  const mousedown = new FakeEvent(checkbox);
  const click = new FakeEvent(checkbox);
  handlers.onCheckboxMousedown.call(plugin, mousedown as unknown as MouseEvent);
  handlers.onCheckboxClickSuppress.call(plugin, click as unknown as MouseEvent);
  const blocked = (e: FakeEvent) => e.prevented && e.stopped;
  if (blocked(mousedown) && blocked(click)) return "handled";
  if (!mousedown.prevented && !mousedown.stopped && !click.prevented && !click.stopped) return "left alone";
  return `mousedown blocked: ${blocked(mousedown)}, click blocked: ${blocked(click)}`;
}

/**
 * Live Preview of `source`. `posOf` plays CodeMirror's posAtDOM: it gives the
 * document position of a node. Add the rendered lines and widgets under
 * `contentDOM`.
 */
export function livePreview(source: string, posOf: (node: FakeElement) => number) {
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
  const plugin = fakePlugin(fakeView("source", editorView), new Map());
  return {
    plugin,
    contentDOM,
    text: () => doc.toString(),
    press: (checkbox: FakeElement) => press(plugin, checkbox),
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
    press: (checkbox: FakeElement) => press(plugin, checkbox),
  };
}
