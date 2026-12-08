import { Text } from "@codemirror/state";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import CheckboxStatesPlugin from "../main";

// The tests run without a browser, so we build tiny fake elements that only have
// what the plugin reads: parentElement, closest(), getAttribute() and classList.
// closest() understands the selectors main.ts uses: "tag", ".class", "tag.class"
// and '[class*="part"]', several of them joined by commas.

class FakeElement {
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

function el(
  tag: string,
  classes: string[],
  attrs: Record<string, string> = {},
  parent: FakeElement | null = null,
): FakeElement {
  return new FakeElement(tag, classes, attrs, parent);
}

const toX = () => "x";

type LivePreviewApply = (view: unknown, checkbox: unknown, transform: (cur: string) => string) => void;

/**
 * Clicks `checkbox` in a fake Live Preview editor that shows `source`, and
 * returns the source after the click. `posOf` plays CodeMirror's posAtDOM: it
 * gives the document position of a node.
 */
function clickInLivePreview(
  source: string,
  checkbox: FakeElement,
  contentDOM: FakeElement,
  posOf: (node: FakeElement) => number,
): string {
  let doc = Text.of(source.split("\n"));
  const editorView = {
    state: { doc },
    contentDOM,
    posAtDOM: (node: FakeElement) => posOf(node),
    dispatch: (tr: { changes: { from: number; to: number; insert: string } }) => {
      doc = doc.replace(tr.changes.from, tr.changes.to, Text.of([tr.changes.insert]));
    },
  };
  const apply = (CheckboxStatesPlugin.prototype as unknown as { applyAtCheckboxInLivePreviewMode: LivePreviewApply })
    .applyAtCheckboxInLivePreviewMode;
  apply.call({}, { editor: { cm: editorView } }, checkbox, toX);
  return doc.toString();
}

describe("Live Preview click on a checkbox inside an embed", () => {
  it("changes nothing when the embed is drawn inline, inside the host's task line", () => {
    // "- [ ] Review ![[Checklist]] today": Obsidian draws the embed inside the
    // .cm-line of the host task. posAtDOM on a node in the embed gives the
    // host line, but the task the user clicked lives in Checklist.md.
    const source = "- [ ] Review ![[Checklist]] today";
    const contentDOM = el("div", ["cm-content"]);
    const line = el("div", ["cm-line"], {}, contentDOM);
    const embed = el("span", ["internal-embed", "markdown-embed", "inline-embed"], {}, line);
    const li = el("li", ["task-list-item"], { "data-task": "", "data-line": "0" }, embed);
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "0" }, li);
    expect(clickInLivePreview(source, checkbox, contentDOM, () => 0)).toBe(source);
  });
});

describe("Live Preview click on a task in a rendered block, like a callout", () => {
  // A callout is one widget. posAtDOM only gives the widget's start, data-line
  // is the task's line relative to that start, and data-task its status.

  /** Builds a callout widget at the top of the editor and returns its checkbox. */
  function calloutCheckbox(dataLine: string, dataTask: string) {
    const contentDOM = el("div", ["cm-content"]);
    const block = el("div", ["cm-embed-block", "cm-callout"], {}, contentDOM);
    const callout = el("div", ["callout"], {}, block);
    const li = el("li", ["task-list-item"], { "data-task": dataTask, "data-line": dataLine }, callout);
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": dataLine }, li);
    return { contentDOM, block, checkbox };
  }

  it("changes the clicked task and no other, when the callout starts the note", () => {
    const source = "> [!todo]\n> - [ ] a\n> - [ ] b";
    const { contentDOM, block, checkbox } = calloutCheckbox("2", "");
    const posOf = (node: FakeElement) => (node === block ? 0 : -1);
    expect(clickInLivePreview(source, checkbox, contentDOM, posOf)).toBe("> [!todo]\n> - [ ] a\n> - [x] b");
  });

  it("adds the widget's start line, when the callout starts lower in the note", () => {
    const source = "intro\n\n> [!todo]\n> - [ ] a\n> - [ ] b";
    const { contentDOM, block, checkbox } = calloutCheckbox("1", "");
    // The callout starts at line 3, which is position 7 ("intro\n\n" is 7 characters).
    const posOf = (node: FakeElement) => (node === block ? 7 : -1);
    expect(clickInLivePreview(source, checkbox, contentDOM, posOf)).toBe("intro\n\n> [!todo]\n> - [x] a\n> - [ ] b");
  });

  it("changes nothing when the line holds a different status than the one shown", () => {
    const source = "> [!todo]\n> - [ ] a\n> - [ ] b";
    const { contentDOM, block, checkbox } = calloutCheckbox("2", "x");
    expect(clickInLivePreview(source, checkbox, contentDOM, (n) => (n === block ? 0 : -1))).toBe(source);
  });

  it("changes nothing when data-line points past the end of the note", () => {
    const source = "> [!todo]\n> - [ ] a";
    const { contentDOM, block, checkbox } = calloutCheckbox("5", "");
    expect(clickInLivePreview(source, checkbox, contentDOM, (n) => (n === block ? 0 : -1))).toBe(source);
  });

  it("changes nothing in a code block widget, such as a Tasks query", () => {
    const source = "```tasks\n- [ ] q\n```";
    const { contentDOM, block, checkbox } = calloutCheckbox("1", "");
    expect(clickInLivePreview(source, checkbox, contentDOM, (n) => (n === block ? 0 : -1))).toBe(source);
  });
});

describe("which checkboxes the plugin handles", () => {
  // checkboxFromEvent checks `target instanceof HTMLInputElement`. Node has no
  // HTMLInputElement, so for these tests our fake element plays that role.
  const globals = globalThis as unknown as Record<string, unknown>;
  beforeAll(() => {
    globals.HTMLInputElement = FakeElement;
  });
  afterAll(() => {
    delete globals.HTMLInputElement;
  });

  type FromEvent = (event: { target: unknown }) => unknown;
  const checkboxFromEvent = (target: FakeElement) =>
    (CheckboxStatesPlugin.prototype as unknown as { checkboxFromEvent: FromEvent }).checkboxFromEvent.call(
      {},
      {
        target,
      },
    );

  const section = () => el("div", ["el-ul"]);

  it("handles an Obsidian task, which has data-line", () => {
    const li = el("li", ["task-list-item"], { "data-line": "0", "data-task": "" }, section());
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "0" }, li);
    expect(checkboxFromEvent(checkbox)).toBe(checkbox);
  });

  it("handles a checkbox in a Live Preview line, which has no data-line", () => {
    const line = el("div", ["cm-line"]);
    const checkbox = el("input", ["task-list-item-checkbox"], {}, line);
    expect(checkboxFromEvent(checkbox)).toBe(checkbox);
  });

  it("leaves a Tasks query result alone, even though it has data-line", () => {
    const li = el("li", ["task-list-item", "plugin-tasks-list-item"], { "data-line": "0", "data-task": "" }, section());
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "0" }, li);
    expect(checkboxFromEvent(checkbox)).toBeNull();
  });

  it("leaves a checkbox in a code block section alone, such as a Dataview query", () => {
    const block = el("div", ["block-language-dataview"]);
    const li = el("li", ["task-list-item"], { "data-line": "0", "data-task": "" }, block);
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "0" }, li);
    expect(checkboxFromEvent(checkbox)).toBeNull();
  });

  it("leaves a checkbox with no data-line on it or on its li alone", () => {
    const li = el("li", ["task-list-item"], {}, section());
    const checkbox = el("input", ["task-list-item-checkbox"], {}, li);
    expect(checkboxFromEvent(checkbox)).toBeNull();
  });

  it("ignores inputs that are not task checkboxes", () => {
    expect(checkboxFromEvent(el("input", ["other"], { "data-line": "0" }, section()))).toBeNull();
  });
});
