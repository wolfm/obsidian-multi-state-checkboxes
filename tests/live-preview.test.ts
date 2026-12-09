import { describe, expect, it } from "vitest";
import CheckboxStatesPlugin from "../main";
import { calloutTask, el, FakeElement, livePreview, task, useFakeInputElement } from "./fakes";

// Each click goes through the plugin's mousedown and click handlers, like a real
// one, with the default cycle: " " -> "/" -> "x". When we cannot tell which line
// a click is for, we leave the event alone ("left alone"), so Obsidian's own
// toggle still works.

useFakeInputElement();

describe("Live Preview click on a task line", () => {
  /** Clicks the checkbox Obsidian draws on the first line of `source`, and returns the source after. */
  function clickFirstLine(source: string) {
    const lp = livePreview(source, () => 0);
    lp.press(el("input", ["task-list-item-checkbox"], {}, el("div", ["cm-line"], {}, lp.contentDOM)));
    return lp.text();
  }

  it("cycles an ordered task with a ) marker", () => {
    expect(clickFirstLine("1) [ ] task")).toBe("1) [/] task");
  });

  it("cycles an ordered task whose marker has 10 digits", () => {
    expect(clickFirstLine("1234567890. [ ] task")).toBe("1234567890. [/] task");
  });

  it("cycles a task in a list nested on the same line", () => {
    expect(clickFirstLine("1. - [ ] task")).toBe("1. - [/] task");
  });

  it("cycles a task whose text holds a paragraph separator (U+2029), which ends no line", () => {
    expect(clickFirstLine("- [ ] a b")).toBe("- [/] a b");
  });

  it("cycles the task and blocks both the mousedown and the click", () => {
    const lp = livePreview("- [ ] a", () => 0);
    const checkbox = el("input", ["task-list-item-checkbox"], {}, el("div", ["cm-line"], {}, lp.contentDOM));
    expect(lp.press(checkbox)).toBe("handled");
    expect(lp.text()).toBe("- [/] a");
  });

  // Obsidian draws line > label > checkbox. The checkbox's margin lies inside
  // the label, so a press there lands on the label, and the browser passes the
  // click on to the checkbox. Obsidian's toggle would then write "[ ]" over "[/]".
  it("cycles the task on a press on the label around the checkbox", () => {
    const lp = livePreview("- [/] doing", () => 0);
    const label = el("label", ["task-list-label"], {}, el("div", ["cm-line"], {}, lp.contentDOM));
    const checkbox = el("input", ["task-list-item-checkbox"], {}, label);
    expect(lp.labelPress(label, checkbox)).toBe(true);
    expect(lp.text()).toBe("- [x] doing");
  });

  it("cycles the task on a click from the keyboard", () => {
    const lp = livePreview("- [/] doing", () => 0);
    const label = el("label", ["task-list-label"], {}, el("div", ["cm-line"], {}, lp.contentDOM));
    const checkbox = el("input", ["task-list-item-checkbox"], {}, label);
    expect(lp.keyboardClick(checkbox)).toBe(true);
    expect(lp.text()).toBe("- [x] doing");
  });

  // On a Mac, Ctrl+click is a right-click: the browser sends a mousedown with the
  // left button and Ctrl held, then a contextmenu, and no click.
  it("only opens our menu on a Mac Ctrl+click, and sets the status picked", () => {
    const lp = livePreview("- [ ] a", () => 0);
    const checkbox = el("input", ["task-list-item-checkbox"], {}, el("div", ["cm-line"], {}, lp.contentDOM));
    const menu = lp.macCtrlClick(checkbox);
    expect(lp.text()).toBe("- [ ] a");
    expect(menu.blocked).toBe(true);
    menu.pick("[x]");
    expect(lp.text()).toBe("- [x] a");
  });

  it("cycles the task once on a Ctrl+click off a Mac, where a click follows", () => {
    const lp = livePreview("- [ ] a", () => 0);
    const checkbox = el("input", ["task-list-item-checkbox"], {}, el("div", ["cm-line"], {}, lp.contentDOM));
    lp.press(checkbox, checkbox, { ctrlKey: true });
    expect(lp.text()).toBe("- [/] a");
  });

  it("cycles a task in a quote inside a list item", () => {
    expect(clickFirstLine("- > - [ ] task")).toBe("- > - [/] task");
  });

  it("leaves a checkbox to Obsidian when we find no task on its line", () => {
    const lp = livePreview("text", () => 0);
    const checkbox = el("input", ["task-list-item-checkbox"], {}, el("div", ["cm-line"], {}, lp.contentDOM));
    expect(lp.press(checkbox)).toBe("left alone");
    expect(lp.text()).toBe("text");
  });

  it("leaves a checkbox in a canvas card, which is in no Markdown view, and shows no menu of ours", () => {
    const lp = livePreview("- [ ] a", () => 0, { inView: false });
    const checkbox = el("input", ["task-list-item-checkbox"], {}, el("div", ["cm-line"], {}, lp.contentDOM));
    expect(lp.press(checkbox)).toBe("left alone");
    expect(lp.rightClick(checkbox)).toMatchObject({ blocked: false, items: null });
    expect(lp.text()).toBe("- [ ] a");
  });
});

describe("Live Preview click on a checkbox inside an embed", () => {
  // The task lives in the embedded note, and Obsidian toggles it there itself.

  it("leaves it to Obsidian when the embed is drawn inline, inside the host's task line", () => {
    // "- [ ] Review ![[Checklist]] today": Obsidian draws the embed inside the
    // .cm-line of the host task. posAtDOM on a node in the embed gives the
    // host line, but the task the user clicked lives in Checklist.md.
    const source = "- [ ] Review ![[Checklist]] today";
    const lp = livePreview(source, () => 0);
    const line = el("div", ["cm-line"], {}, lp.contentDOM);
    const embed = el("span", ["internal-embed", "markdown-embed", "inline-embed"], {}, line);
    expect(lp.press(task(embed, "0", ""))).toBe("left alone");
    expect(lp.text()).toBe(source);
  });

  it("leaves it to Obsidian when the embed is a block of its own", () => {
    const source = "![[Checklist]]";
    const lp = livePreview(source, () => 0);
    const embed = el("div", ["cm-embed-block", "internal-embed", "markdown-embed"], {}, lp.contentDOM);
    const preview = el("div", ["markdown-preview-view"], {}, embed);
    expect(lp.press(task(preview, "0", ""))).toBe("left alone");
    expect(lp.text()).toBe(source);
  });
});

describe("Live Preview click on a task in a rendered block, like a callout", () => {
  // A callout is one widget. posAtDOM only gives the widget's start, data-line
  // is the task's line relative to that start, and data-task its status.
  // Obsidian puts data-line on the checkbox only, not on its li.

  /** Live Preview of `source` with a callout widget at `start` and a checkbox in it. */
  function callout(source: string, start: number, dataLine: string, dataTask: string) {
    let block: FakeElement | null = null;
    const lp = livePreview(source, (node) => (node === block ? start : -1));
    block = el("div", ["cm-embed-block", "cm-callout"], {}, lp.contentDOM);
    const list = el("ul", [], {}, el("div", ["callout-content"], {}, el("div", ["callout"], {}, block)));
    const checkbox = calloutTask(list, dataLine, dataTask);
    return { lp, checkbox };
  }

  /** Adds a task to the item of `checkbox`, in a list of its own, as Obsidian draws a subtask. */
  const subtask = (checkbox: FakeElement, dataLine: string, dataTask: string) =>
    calloutTask(el("ul", [], {}, checkbox.parentElement), dataLine, dataTask);

  it("changes the clicked task and no other, when the callout starts the note", () => {
    const { lp, checkbox } = callout("> [!todo]\n> - [ ] a\n> - [ ] b", 0, "2", "");
    expect(lp.press(checkbox)).toBe("handled");
    expect(lp.text()).toBe("> [!todo]\n> - [ ] a\n> - [/] b");
  });

  it("adds the widget's start line, when the callout starts lower in the note", () => {
    // The callout starts at line 3, which is position 7 ("intro\n\n" is 7 characters).
    const { lp, checkbox } = callout("intro\n\n> [!todo]\n> - [ ] a\n> - [ ] b", 7, "1", "");
    lp.press(checkbox);
    expect(lp.text()).toBe("intro\n\n> [!todo]\n> - [/] a\n> - [ ] b");
  });

  it("changes the inner task when its line holds two and the inner checkbox is clicked", () => {
    // The callout draws "- [ ] - [ ] b" as a task whose item holds a list with
    // a second task, and both checkboxes get the same data-line.
    const { lp, checkbox: outer } = callout("> [!todo]\n> - [ ] - [ ] b", 0, "1", "");
    const inner = subtask(outer, "1", "");
    expect(lp.press(inner)).toBe("handled");
    expect(lp.text()).toBe("> [!todo]\n> - [ ] - [/] b");
  });

  it("cycles a subtask", () => {
    const { lp, checkbox: parent } = callout("> [!todo]\n> - [/] a\n>   - [/] b", 0, "1", "/");
    expect(lp.press(subtask(parent, "2", "/"))).toBe("handled");
    expect(lp.text()).toBe("> [!todo]\n> - [/] a\n>   - [x] b");
  });

  it("changes the checkbox that was clicked on a subtask's line that holds two", () => {
    const source = "> [!todo]\n> - [ ] a\n>   - [ ] - [ ] c";
    const { lp, checkbox: parent } = callout(source, 0, "1", "");
    const first = subtask(parent, "2", "");
    const second = subtask(first, "2", "");
    lp.press(first);
    expect(lp.text()).toBe("> [!todo]\n> - [ ] a\n>   - [/] - [ ] c");
    lp.press(second);
    expect(lp.text()).toBe("> [!todo]\n> - [ ] a\n>   - [/] - [/] c");
  });

  it("leaves it to Obsidian when the line holds a different status than the one shown", () => {
    const source = "> [!todo]\n> - [ ] a\n> - [ ] b";
    const { lp, checkbox } = callout(source, 0, "2", "x");
    expect(lp.press(checkbox)).toBe("left alone");
    expect(lp.text()).toBe(source);
  });

  it("leaves it to Obsidian when data-line points past the end of the note", () => {
    const source = "> [!todo]\n> - [ ] a";
    const { lp, checkbox } = callout(source, 0, "5", "");
    expect(lp.press(checkbox)).toBe("left alone");
    expect(lp.text()).toBe(source);
  });

  it("leaves a task that a plugin rendered inside a callout task's text to that plugin", () => {
    // Dataview renders the Markdown of an inline query inside the host task's
    // text, and its data-line counts from that Markdown: 1 points at "pay rent".
    const source = "> [!todo] T\n> - [ ] pay rent\n> - [ ] see $= dv.paragraph('x\\n- [ ] q')";
    const { lp, checkbox: host } = callout(source, 0, "2", "");
    const query = el("span", ["dataview", "dataview-inline-query"], {}, host.parentElement);
    const checkbox = task(el("ul", ["contains-task-list"], {}, el("div", [], {}, query)), "1", "");
    expect(lp.press(checkbox)).toBe("left alone");
    expect(lp.text()).toBe(source);
  });

  it("leaves a checkbox in a code block widget, such as a query, alone", () => {
    const source = "```query\n- [ ] q\n```";
    const { lp, checkbox } = callout(source, 0, "1", "");
    expect(lp.press(checkbox)).toBe("left alone");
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
    const query = el("div", ["block-language-tasks"], {}, section());
    const li = el("li", ["task-list-item", "plugin-tasks-list-item"], { "data-line": "0", "data-task": "" }, query);
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "0" }, li);
    expect(checkboxFromEvent(checkbox)).toBeNull();
  });

  // With the Tasks plugin on, reading view shows each task of the note as Tasks
  // draws it, with the class of its query results and the note's own data-line.
  it("handles a note task that the Tasks plugin drew in reading view", () => {
    const li = el("li", ["task-list-item", "plugin-tasks-list-item"], { "data-line": "0", "data-task": "" }, section());
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "0" }, li);
    expect(checkboxFromEvent(checkbox)).toBe(checkbox);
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

  // Markdown never puts a list inside a paragraph or inline text, so a plugin
  // drew it there from its own text.
  it("leaves a task list inside a paragraph or inline text alone", () => {
    for (const tag of ["p", "span"]) {
      const host = el("li", ["task-list-item"], { "data-line": "0", "data-task": "" }, section());
      const inline = el(tag, [], {}, host);
      const li = el("li", ["task-list-item"], { "data-line": "0", "data-task": "" }, el("ul", [], {}, inline));
      const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "0" }, li);
      expect(checkboxFromEvent(checkbox)).toBeNull();
    }
  });

  // In a loose list, where blank lines split the items, the checkbox sits in a
  // paragraph inside its own item. That paragraph is not around the list.
  it("handles a task of a loose list, whose checkbox sits in a paragraph", () => {
    const li = el("li", ["task-list-item"], { "data-line": "0", "data-task": "" }, section());
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "0" }, el("p", [], {}, li));
    expect(checkboxFromEvent(checkbox)).toBe(checkbox);
  });

  it("ignores inputs that are not task checkboxes", () => {
    expect(checkboxFromEvent(el("input", ["other"], { "data-line": "0" }, section()))).toBeNull();
  });

  it("handles Obsidian's own Live Preview checkbox in its label in the line", () => {
    const label = el("label", ["task-list-label"], {}, el("div", ["cm-line"]));
    const checkbox = el("input", ["task-list-item-checkbox"], {}, label);
    expect(checkboxFromEvent(checkbox)).toBe(checkbox);
  });

  // A widget inside a Live Preview line, like an inline embed, can hold checkboxes
  // that other plugins drew. Being inside the line does not make them ours.
  it("leaves a Tasks query result alone when it sits in an inline embed in a Live Preview line", () => {
    const embed = el("span", ["internal-embed", "markdown-embed", "inline-embed"], {}, el("div", ["cm-line"]));
    const query = el("div", ["block-language-tasks"], {}, embed);
    const li = el("li", ["task-list-item", "plugin-tasks-list-item"], { "data-line": "0", "data-task": "" }, query);
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "0" }, li);
    expect(checkboxFromEvent(checkbox)).toBeNull();
  });

  it("leaves a Dataview inline query result alone, which has no data-line, in a Live Preview line", () => {
    const query = el("span", ["dataview", "dataview-inline-query"], {}, el("div", ["cm-line"]));
    const li = el(
      "li",
      ["task-list-item", "dataview"],
      { "data-task": "" },
      el("ul", ["contains-task-list"], {}, query),
    );
    const checkbox = el("input", ["task-list-item-checkbox"], {}, li);
    expect(checkboxFromEvent(checkbox)).toBeNull();
  });
});

describe("Live Preview click on a checkbox another plugin drew inside a line", () => {
  it("leaves a Dataview inline query on a task line to Dataview and keeps the host task as it is", () => {
    // posAtDOM on the query's checkbox gives the host line, which is a task too.
    const source = "- [ ] Today $= dv.taskList(dv.pages().file.tasks)";
    const lp = livePreview(source, () => 0);
    const query = el("span", ["dataview", "dataview-inline-query"], {}, el("div", ["cm-line"], {}, lp.contentDOM));
    const li = el(
      "li",
      ["task-list-item", "dataview"],
      { "data-task": "" },
      el("ul", ["contains-task-list"], {}, query),
    );
    const checkbox = el("input", ["task-list-item-checkbox"], {}, li);
    expect(lp.press(checkbox)).toBe("left alone");
    expect(lp.text()).toBe(source);
  });

  it("changes nothing for a task another plugin rendered inside a line, even with data-line", () => {
    // Markdown that a plugin renders inline gets data-line relative to its own
    // text, so it says nothing about the lines of this note.
    const source = "- [ ] host $= dv.paragraph('- [ ] x')";
    const lp = livePreview(source, () => 0);
    const widget = el("span", ["dataview", "dataview-inline-query"], {}, el("div", ["cm-line"], {}, lp.contentDOM));
    lp.press(task(widget, "0", ""));
    expect(lp.text()).toBe(source);
  });

  it("leaves a Tasks query result in an inline embed to Tasks", () => {
    const source = "- [ ] Review ![[Queries]] today";
    const lp = livePreview(source, () => 0);
    const line = el("div", ["cm-line"], {}, lp.contentDOM);
    const embed = el("span", ["internal-embed", "markdown-embed", "inline-embed"], {}, line);
    const query = el("div", ["block-language-tasks"], {}, embed);
    const checkbox = task(query, "0", "", ["plugin-tasks-list-item"]);
    expect(lp.press(checkbox)).toBe("left alone");
    expect(lp.text()).toBe(source);
  });
});
