import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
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
