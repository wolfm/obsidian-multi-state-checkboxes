import { describe, expect, it } from "vitest";
import CheckboxStatesPlugin from "../main";
import { el, FakeElement, livePreview, useFakeInputElement } from "./fakes";

// Each click goes through the plugin's mousedown and click handlers, like a real
// one, with the default cycle: " " -> "/" -> "x".

useFakeInputElement();

describe("Live Preview click on a checkbox inside an embed", () => {
  it("changes nothing when the embed is drawn inline, inside the host's task line", () => {
    // "- [ ] Review ![[Checklist]] today": Obsidian draws the embed inside the
    // .cm-line of the host task. posAtDOM on a node in the embed gives the
    // host line, but the task the user clicked lives in Checklist.md.
    const source = "- [ ] Review ![[Checklist]] today";
    const lp = livePreview(source, () => 0);
    const line = el("div", ["cm-line"], {}, lp.contentDOM);
    const embed = el("span", ["internal-embed", "markdown-embed", "inline-embed"], {}, line);
    const li = el("li", ["task-list-item"], { "data-task": "", "data-line": "0" }, embed);
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "0" }, li);
    lp.press(checkbox);
    expect(lp.text()).toBe(source);
  });
});

describe("Live Preview click on a task in a rendered block, like a callout", () => {
  // A callout is one widget. posAtDOM only gives the widget's start, data-line
  // is the task's line relative to that start, and data-task its status.

  /** Live Preview of `source` with a callout widget at `start` and a checkbox in it. */
  function callout(source: string, start: number, dataLine: string, dataTask: string) {
    let block: FakeElement | null = null;
    const lp = livePreview(source, (node) => (node === block ? start : -1));
    block = el("div", ["cm-embed-block", "cm-callout"], {}, lp.contentDOM);
    const box = el("div", ["callout"], {}, block);
    const li = el("li", ["task-list-item"], { "data-task": dataTask, "data-line": dataLine }, box);
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": dataLine }, li);
    return { lp, checkbox };
  }

  it("changes the clicked task and no other, when the callout starts the note", () => {
    const { lp, checkbox } = callout("> [!todo]\n> - [ ] a\n> - [ ] b", 0, "2", "");
    lp.press(checkbox);
    expect(lp.text()).toBe("> [!todo]\n> - [ ] a\n> - [/] b");
  });

  it("adds the widget's start line, when the callout starts lower in the note", () => {
    // The callout starts at line 3, which is position 7 ("intro\n\n" is 7 characters).
    const { lp, checkbox } = callout("intro\n\n> [!todo]\n> - [ ] a\n> - [ ] b", 7, "1", "");
    lp.press(checkbox);
    expect(lp.text()).toBe("intro\n\n> [!todo]\n> - [/] a\n> - [ ] b");
  });

  it("changes nothing when the line holds a different status than the one shown", () => {
    const source = "> [!todo]\n> - [ ] a\n> - [ ] b";
    const { lp, checkbox } = callout(source, 0, "2", "x");
    lp.press(checkbox);
    expect(lp.text()).toBe(source);
  });

  it("changes nothing when data-line points past the end of the note", () => {
    const source = "> [!todo]\n> - [ ] a";
    const { lp, checkbox } = callout(source, 0, "5", "");
    lp.press(checkbox);
    expect(lp.text()).toBe(source);
  });

  it("changes nothing in a code block widget, such as a Tasks query", () => {
    const source = "```tasks\n- [ ] q\n```";
    const { lp, checkbox } = callout(source, 0, "1", "");
    lp.press(checkbox);
    expect(lp.text()).toBe(source);
  });
});

describe("which checkboxes the plugin handles", () => {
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
