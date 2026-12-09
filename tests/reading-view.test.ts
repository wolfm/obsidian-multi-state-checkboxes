import { describe, expect, it } from "vitest";
import {
  applyReadingViewClick,
  isCodeFenceLine,
  sourceLineFromDataLine,
  taskCharFromDataTask,
  transformCheckboxAtLine,
} from "../main";
import { el, readingView, task, useFakeInputElement } from "./fakes";

// Reading view used to find the clicked checkbox by counting rendered checkboxes
// and editing the Nth checkbox line in the file. Anything that renders differently
// from the source shifted that count, so the wrong line changed. Now we only edit
// the exact line (section start + data-line) after checking it, and otherwise we
// change nothing. These tests cover that.

const toX = () => "x";

describe("taskCharFromDataTask", () => {
  it("reads an empty data-task as a blank checkbox", () => {
    expect(taskCharFromDataTask("")).toBe(" ");
  });

  it("returns the character as it is for any other status", () => {
    expect(taskCharFromDataTask("x")).toBe("x");
    expect(taskCharFromDataTask("/")).toBe("/");
  });

  it("returns null when the attribute is missing or not one character", () => {
    expect(taskCharFromDataTask(null)).toBeNull();
    expect(taskCharFromDataTask("xx")).toBeNull();
  });
});

describe("sourceLineFromDataLine", () => {
  it("adds the relative data-line to the section start", () => {
    expect(sourceLineFromDataLine(3, "2")).toBe(5);
  });

  it("returns null when data-line is missing, negative or not a number", () => {
    expect(sourceLineFromDataLine(3, null)).toBeNull();
    expect(sourceLineFromDataLine(3, "-1")).toBeNull();
    expect(sourceLineFromDataLine(3, "abc")).toBeNull();
    expect(sourceLineFromDataLine(3, "")).toBeNull();
  });
});

describe("transformCheckboxAtLine", () => {
  it("given a callout task, changes exactly that line and keeps the > prefix", () => {
    const content = "intro\n> [!todo] T\n> - [ ] a\n> - [ ] b\n";
    expect(transformCheckboxAtLine(content, 3, " ", toX)).toBe("intro\n> [!todo] T\n> - [ ] a\n> - [x] b\n");
  });

  it("returns null when the line holds a different status than the one rendered", () => {
    expect(transformCheckboxAtLine("- [/] a\n", 0, " ", toX)).toBeNull();
  });

  it("returns null when the line is not a checkbox or does not exist", () => {
    expect(transformCheckboxAtLine("text\n- [ ] a", 0, " ", toX)).toBeNull();
    expect(transformCheckboxAtLine("- [ ] a", 4, " ", toX)).toBeNull();
  });

  it("returns null when the rendered text differs from the file anywhere, so a stale render never edits", () => {
    const rendered = "- [ ] old\n- [ ] b";
    const content = "- [ ] new\n- [ ] b";
    expect(transformCheckboxAtLine(content, 0, " ", toX, rendered)).toBeNull();
    // Line 1 is the same in both, but the render is still stale, so we don't trust it.
    expect(transformCheckboxAtLine(content, 1, " ", toX, rendered)).toBeNull();
  });

  it("returns null for a heading embed excerpt, even when the file has the same task at that index", () => {
    // ![[note#Evening]] renders only the excerpt and counts lines from it.
    const content = "- [ ] meds\n## Evening\n- [ ] meds";
    expect(transformCheckboxAtLine(content, 0, " ", toX, "- [ ] meds")).toBeNull();
    const daily = "# A\n- [ ] t\n# H\n- [ ] t\n";
    expect(transformCheckboxAtLine(daily, 1, " ", toX, "# H\n- [ ] t")).toBeNull();
  });

  it("keeps CRLF endings and compares lines without them", () => {
    const content = "a\r\n- [ ] b\r\n";
    expect(transformCheckboxAtLine(content, 1, " ", toX, "a\n- [ ] b\n")).toBe("a\r\n- [x] b\r\n");
  });

  it("returns the content unchanged when the transform keeps the same character", () => {
    expect(transformCheckboxAtLine("- [x] a", 0, "x", toX)).toBe("- [x] a");
  });

  // Notepad and PowerShell 5 save UTF-8 with a byte order mark (U+FEFF) at the
  // start. vault.process() gives us the file with the mark, but the text reading
  // view rendered from has it stripped.
  it("edits a file that starts with a byte order mark, keeps the mark, and accepts rendered text without it", () => {
    const content = "﻿# BOM\n- [ ] alpha\n- [ ] bravo\n";
    const rendered = "# BOM\n- [ ] alpha\n- [ ] bravo\n";
    expect(transformCheckboxAtLine(content, 2, " ", toX, rendered)).toBe("﻿# BOM\n- [ ] alpha\n- [x] bravo\n");
  });

  it("edits a task on the first line of a file with a byte order mark", () => {
    const content = "﻿- [ ] a\n- [ ] b";
    expect(transformCheckboxAtLine(content, 0, " ", toX, "- [ ] a\n- [ ] b")).toBe("﻿- [x] a\n- [ ] b");
  });
});

describe("isCodeFenceLine", () => {
  it("is true for a fence line at the top of a block", () => {
    expect(isCodeFenceLine("```tasks")).toBe(true);
    expect(isCodeFenceLine("~~~dataview")).toBe(true);
    expect(isCodeFenceLine("````")).toBe(true);
    expect(isCodeFenceLine("   ~~~ a`b")).toBe(true);
  });

  // A section that starts with "> ```" is a blockquote. The code block is only
  // its first part, and real tasks can follow it in the same section.
  it("is false for a fence inside a blockquote", () => {
    expect(isCodeFenceLine("> ```tasks")).toBe(false);
    expect(isCodeFenceLine("> > ```")).toBe(false);
    expect(isCodeFenceLine(">```")).toBe(false);
    expect(isCodeFenceLine("> ~~~")).toBe(false);
  });

  // CommonMark: the info string of a backtick fence cannot hold a backtick, so
  // "```a``` b" is a paragraph that starts with inline code. A tilde fence can.
  it("is false for backticks followed by another backtick on the line", () => {
    expect(isCodeFenceLine("```a``` b")).toBe(false);
    expect(isCodeFenceLine("``` js`")).toBe(false);
  });

  it("answers at once for a line nested in many quotes", () => {
    for (const line of ["> ".repeat(25) + "- [ ] task", ">   ".repeat(25) + "x"]) {
      const start = performance.now();
      isCodeFenceLine(line);
      expect(performance.now() - start).toBeLessThan(50);
    }
  });

  it("is false for list, callout and indented-code lines", () => {
    expect(isCodeFenceLine("- [ ] a")).toBe(false);
    expect(isCodeFenceLine("- ```")).toBe(false);
    expect(isCodeFenceLine("1. ```")).toBe(false);
    expect(isCodeFenceLine("> - [ ] a")).toBe(false);
    expect(isCodeFenceLine("> [!note]")).toBe(false);
    expect(isCodeFenceLine("    ```")).toBe(false);
  });
});

describe("applyReadingViewClick", () => {
  const click = { line: null, renderedText: null, expectedChar: null };

  it("given an exact line, edits that line and no other", () => {
    const content = "- [ ] a\n- [ ] b\n- [ ] c\n";
    const result = applyReadingViewClick(content, { ...click, line: 2, expectedChar: " " }, toX);
    expect(result).toBe("- [ ] a\n- [ ] b\n- [x] c\n");
  });

  it("given an exact line that fails the check, changes nothing", () => {
    const content = "- [ ] a\n- [/] b\n";
    const result = applyReadingViewClick(content, { ...click, line: 1, expectedChar: " " }, toX);
    expect(result).toBe(content);
  });

  it("given a stale render, changes nothing, even though line 0 holds a task with the same status", () => {
    // Someone inserted "new" at the top before reading view re-rendered.
    const content = "- [ ] new\n- [ ] a\n- [ ] b";
    const stale = { line: 0, renderedText: "- [ ] a\n- [ ] b", expectedChar: " " };
    expect(applyReadingViewClick(content, stale, toX)).toBe(content);
  });

  it("given a heading embed excerpt, changes nothing in the embedded note", () => {
    const content = "- [ ] meds\n## Evening\n- [ ] meds";
    const embed = { line: 0, renderedText: "- [ ] meds", expectedChar: " " };
    expect(applyReadingViewClick(content, embed, toX)).toBe(content);
  });

  it("given nothing it can trust, such as an embed it cannot resolve, changes nothing", () => {
    const content = "- [ ] a\n- [ ] b\n";
    expect(applyReadingViewClick(content, click, toX)).toBe(content);
    expect(applyReadingViewClick(content, { ...click, line: 0, expectedChar: "/" }, toX)).toBe(content);
  });

  it("given an exact line but no rendered status, changes nothing", () => {
    const content = "- [ ] a\n- [ ] b\n";
    expect(applyReadingViewClick(content, { ...click, line: 1 }, toX)).toBe(content);
  });
});

describe("applyReadingViewClick without a section mapping", () => {
  // Without a section mapping we have no exact line. We used to count rendered
  // checkboxes then, but the count kept getting fences, comments and indented
  // code wrong, and a wrong count edits the wrong task. Now such a click changes
  // nothing.
  const noMapping = { line: null, renderedText: null, expectedChar: " " };

  it("changes nothing for a task after a fence on a list item that holds a quoted task", () => {
    const content = "- ```\n  > - [ ] fake\n  ```\n- [ ] real";
    expect(applyReadingViewClick(content, noMapping, toX)).toBe(content);
  });

  it("changes nothing when HTML comments hold backticks that look like fences", () => {
    const content = "<!--\n```\n-->\n- [ ] A\n<!--\n```\n-->\n- [ ] B";
    expect(applyReadingViewClick(content, noMapping, toX)).toBe(content);
  });

  it("changes nothing for a task after an indented code block that holds a quoted task", () => {
    const content = "    > - [ ] fake\n\n- [ ] real";
    expect(applyReadingViewClick(content, noMapping, toX)).toBe(content);
  });

  it("changes nothing in a plain list either", () => {
    const content = "- [ ] a\n- [ ] b\n";
    expect(applyReadingViewClick(content, noMapping, toX)).toBe(content);
  });
});

// Clicks through the plugin's mousedown and click handlers, like a real one, with
// the default cycle: " " -> "/" -> "x".
describe("reading view click on a task", () => {
  useFakeInputElement();

  /** Clicks the task on `line` of `content`, rendered as one section from line 0 to the end. */
  function clickTask(content: string, line: number, status = "") {
    const view = readingView(content);
    const lineEnd = content.split("\n").length - 1;
    view.press(task(view.section(0, lineEnd), String(line), status));
    return view.text();
  }

  it("cycles a task in a blockquote that opens with a code block", () => {
    // The whole blockquote is one section, and its first line opens a fence.
    expect(clickTask("> ```js\n> let a = 1\n> ```\n> - [ ] task", 3)).toBe("> ```js\n> let a = 1\n> ```\n> - [/] task");
    expect(clickTask("> ~~~\n> code\n> ~~~\n> - [ ] task", 3)).toBe("> ~~~\n> code\n> ~~~\n> - [/] task");
    expect(clickTask("> > ```\n> > code\n> > ```\n> > - [ ] task", 3)).toBe(
      "> > ```\n> > code\n> > ```\n> > - [/] task",
    );
  });

  it("cycles a task in a blockquote that opens with inline code of three backticks", () => {
    expect(clickTask("> ```a``` b\n> - [ ] task", 1)).toBe("> ```a``` b\n> - [/] task");
  });

  it("cycles a task nested 25 quotes deep at once", () => {
    const start = performance.now();
    expect(clickTask("> ".repeat(25) + "- [ ] task", 0)).toBe("> ".repeat(25) + "- [/] task");
    expect(performance.now() - start).toBeLessThan(50);
  });

  it("changes nothing in a section that is a code block, such as a query", () => {
    expect(clickTask("```query\n- [ ] q\n```", 1)).toBe("```query\n- [ ] q\n```");
  });

  it("cycles an ordered task with a ) marker", () => {
    expect(clickTask("1) [ ] task\n2) [ ] next", 1)).toBe("1) [ ] task\n2) [/] next");
  });

  it("cycles an ordered task whose marker has 10 digits", () => {
    expect(clickTask("1234567890. [ ] task", 0)).toBe("1234567890. [/] task");
  });

  it("cycles a task in a list nested on the same line", () => {
    expect(clickTask("- - [ ] task", 0)).toBe("- - [/] task");
  });

  it("cycles a task in a list nested on the same line, drawn inside the outer item", () => {
    // The outer item has no checkbox, so it is not a task-list-item.
    const view = readingView("- - [ ] task");
    const outer = el("li", [], { "data-line": "0" }, el("ul", [], {}, view.section(0, 0)));
    view.press(task(el("ul", [], {}, outer), "0", ""));
    expect(view.text()).toBe("- - [/] task");
  });

  // A list item can start with a quote: "- > - [/] task" is a list item that
  // holds a quote that holds the task.
  describe("in a quote inside a list item", () => {
    function quotedTask(content: string) {
      const view = readingView(content);
      const outer = el("li", [], { "data-line": "0" }, el("ul", [], {}, view.section(0, 0)));
      const checkbox = task(el("ul", [], {}, el("blockquote", [], {}, outer)), "0", "/");
      return { view, checkbox };
    }

    it("cycles the task", () => {
      for (const content of ["- > - [/] task", "1. > - [/] task"]) {
        const { view, checkbox } = quotedTask(content);
        expect(view.press(checkbox)).toBe("handled");
        expect(view.text()).toBe(content.replace("[/]", "[x]"));
      }
    });

    it("shows our status menu and sets the status picked", () => {
      const { view, checkbox } = quotedTask("- > - [/] task");
      const menu = view.rightClick(checkbox);
      expect(menu.blocked).toBe(true);
      menu.pick("[x]");
      expect(view.text()).toBe("- > - [x] task");
    });
  });

  // Reading view draws "- [ ] - [ ] b" as a task whose item holds a list with a
  // second task. Both checkboxes get the same data-line.
  describe("on a line that holds two tasks", () => {
    function twoTasks(content: string, outerStatus: string, innerStatus: string) {
      const view = readingView(content);
      const outer = task(view.section(0, 0), "0", outerStatus);
      const inner = task(el("ul", [], {}, outer.parentElement), "0", innerStatus);
      return { view, outer, inner };
    }

    it("cycles the inner task when the inner checkbox is clicked", () => {
      const { view, inner } = twoTasks("- [ ] - [ ] b", "", "");
      expect(view.press(inner)).toBe("handled");
      expect(view.text()).toBe("- [ ] - [/] b");
    });

    it("cycles the outer task when the outer checkbox is clicked", () => {
      const { view, outer } = twoTasks("- [ ] - [ ] b", "", "");
      expect(view.press(outer)).toBe("handled");
      expect(view.text()).toBe("- [/] - [ ] b");
    });

    it("checks the inner task's own status", () => {
      const { view, inner } = twoTasks("> 1. [x] - [ ] b", "x", "");
      expect(view.press(inner)).toBe("handled");
      expect(view.text()).toBe("> 1. [x] - [/] b");
    });

    it("sets the status picked in the menu on the inner task", () => {
      const { view, inner } = twoTasks("- [ ] - [ ] b", "", "");
      view.rightClick(inner).pick("[x]");
      expect(view.text()).toBe("- [ ] - [x] b");
    });
  });

  it("cycles a subtask of a loose list, whose checkboxes sit in paragraphs", () => {
    const view = readingView("- [ ] a\n\n  - [ ] b");
    const parent = el("li", ["task-list-item"], { "data-line": "0", "data-task": "" }, view.section(0, 2));
    el("input", ["task-list-item-checkbox"], { "data-line": "0" }, el("p", [], {}, parent));
    const child = el("li", ["task-list-item"], { "data-line": "2", "data-task": "" }, el("ul", [], {}, parent));
    const checkbox = el("input", ["task-list-item-checkbox"], { "data-line": "2" }, el("p", [], {}, child));
    expect(view.press(checkbox)).toBe("handled");
    expect(view.text()).toBe("- [ ] a\n\n  - [/] b");
  });

  // With the Tasks plugin on, reading view shows each task of the note as Tasks
  // draws it: same data-line and data-task, plus the class of its query results.
  // Left to Tasks, a click only turns the task on and off.
  it("cycles a note task that the Tasks plugin drew, and shows our menu for it", () => {
    const view = readingView("- [/] doing");
    const checkbox = task(view.section(0, 0), "0", "/", ["plugin-tasks-list-item"]);
    expect(view.rightClick(checkbox).blocked).toBe(true);
    expect(view.press(checkbox)).toBe("handled");
    expect(view.text()).toBe("- [x] doing");
  });

  it("cycles a task whose text holds a line separator (U+2028), which ends no line", () => {
    expect(clickTask("- [ ] a b\n- [ ] c", 0)).toBe("- [/] a b\n- [ ] c");
  });
});

// When we cannot tell which line a click is for, we leave the event alone, so
// Obsidian's own toggle still works. Blocking it and then changing nothing would
// leave a checkbox that does nothing at all.
describe("reading view click we cannot map is left to Obsidian", () => {
  useFakeInputElement();

  it("handles a task we can map, and blocks both the mousedown and the click", () => {
    const view = readingView("> - [ ] a");
    expect(view.press(task(view.section(0, 0), "0", ""))).toBe("handled");
    expect(view.text()).toBe("> - [/] a");
  });

  it("blocks the click that ends a handled press, even when the checkbox was drawn again in between", () => {
    const view = readingView("- [ ] a");
    const section = view.section(0, 0);
    expect(view.press(task(section, "0", ""), task(section, "0", "/"))).toBe("handled");
    expect(view.text()).toBe("- [/] a");
  });

  it("leaves a task in a section rendered before the plugin loaded", () => {
    const view = readingView("- [ ] a");
    const unknownSection = el("div", ["el-ul"], {}, view.root);
    expect(view.press(task(unknownSection, "0", ""))).toBe("left alone");
    expect(view.text()).toBe("- [ ] a");
  });

  it("leaves a task whose status differs from the line it points to", () => {
    const view = readingView("- [/] a");
    expect(view.press(task(view.section(0, 0), "0", ""))).toBe("left alone");
    expect(view.text()).toBe("- [/] a");
  });

  it("leaves a task whose data-line points outside its section", () => {
    // Markdown that a plugin renders inside a section counts data-line from its
    // own text, so it can point at a task in the next section.
    const view = readingView("text\n- [ ] b");
    expect(view.press(task(view.section(0, 0), "1", ""))).toBe("left alone");
    expect(view.text()).toBe("text\n- [ ] b");
  });

  it("leaves a task that a plugin rendered inside another task's text to that plugin", () => {
    // Dataview renders the Markdown of an inline query inside the host task's
    // text, and its data-line counts from that Markdown: 0 points at "pay rent".
    const content = "- [ ] pay rent\n- [ ] see `$= dv.paragraph('- [ ] q')`";
    const view = readingView(content);
    const host = task(el("ul", [], {}, view.section(0, 1)), "1", "");
    const query = el("span", ["dataview", "dataview-inline-query"], {}, host.parentElement);
    const checkbox = task(el("ul", ["contains-task-list"], {}, el("div", [], {}, query)), "0", "");
    expect(view.press(checkbox)).toBe("left alone");
    expect(view.text()).toBe(content);
  });

  it("leaves a task in a section that is a code block", () => {
    const view = readingView("```query\n- [ ] q\n```");
    expect(view.press(task(view.section(0, 2), "1", ""))).toBe("left alone");
  });

  it("leaves a task in a hover popover, which is in no Markdown view, and shows no menu of ours", () => {
    const view = readingView("- [ ] a", { inView: false });
    const checkbox = task(view.section(0, 0), "0", "");
    expect(view.press(checkbox)).toBe("left alone");
    expect(view.rightClick(checkbox)).toMatchObject({ blocked: false, items: null });
  });

  it("leaves a click from the keyboard to Obsidian when we cannot map it", () => {
    const view = readingView("- [/] a");
    expect(view.keyboardClick(task(view.section(0, 0), "0", ""))).toBe(false);
    expect(view.text()).toBe("- [/] a");
  });
});

// ![[note]] embeds the whole note. Reading view renders it with the note's own
// sections, so data-line counts from the embedded note and the click maps to it.
describe("reading view click on a task in an embedded note", () => {
  useFakeInputElement();

  /**
   * The shape Obsidian draws for ![[note]]: the embed is a span in a paragraph
   * of the host note, and holds a preview of its own with the note's sections.
   */
  function embeddedTask(src: string, text: string, lineStart: number, dataLine: string) {
    const content = "# A\n- [ ] t\n# B\n- [ ] t";
    const view = readingView(content);
    const paragraph = el("p", [], {}, el("div", ["el-p"], {}, view.root));
    const embed = el("span", ["internal-embed", "markdown-embed", "inline-embed", "is-loaded"], { src }, paragraph);
    const inner = el("div", ["markdown-preview-view"], {}, el("div", ["markdown-embed-content"], {}, embed));
    const section = view.section(lineStart, lineStart, {
      text,
      parent: el("div", ["markdown-preview-sizer"], {}, inner),
    });
    const checkbox = task(el("ul", ["contains-task-list"], {}, section), dataLine, "");
    return { view, content, checkbox };
  }

  it("cycles the task in the embedded note", () => {
    const { view, checkbox } = embeddedTask("note", "# A\n- [ ] t\n# B\n- [ ] t", 3, "0");
    expect(view.press(checkbox)).toBe("handled");
    expect(view.text()).toBe("# A\n- [ ] t\n# B\n- [/] t");
  });

  it("counts the checkboxes of a line only inside the embed, not the host task around it", () => {
    // "- [ ] ![[inner]]" in the host, and inner.md starts with "- [ ] - [ ] b".
    // The host task has data-line 0 too, but it is a line of another note, so
    // clicking the first embedded checkbox must change the first one.
    const content = "- [ ] - [ ] b";
    const view = readingView(content);
    const hostTask = task(el("ul", ["contains-task-list"], {}, view.root), "0", "").closest("li")!;
    const paragraph = el("p", [], {}, hostTask);
    const embed = el(
      "span",
      ["internal-embed", "markdown-embed", "inline-embed", "is-loaded"],
      { src: "inner" },
      paragraph,
    );
    const inner = el("div", ["markdown-preview-view"], {}, el("div", ["markdown-embed-content"], {}, embed));
    const section = view.section(0, 0, { text: content, parent: el("div", ["markdown-preview-sizer"], {}, inner) });
    const first = task(el("ul", ["contains-task-list"], {}, section), "0", "");
    expect(view.press(first)).toBe("handled");
    expect(view.text()).toBe("- [/] - [ ] b");
  });

  it("leaves a task in a heading embed to Obsidian: it is rendered from an excerpt", () => {
    // ![[note#B]] renders only "# B\n- [ ] t" and counts its lines from there.
    const { view, content, checkbox } = embeddedTask("note#B", "# B\n- [ ] t", 1, "0");
    expect(view.press(checkbox)).toBe("left alone");
    expect(view.text()).toBe(content);
  });
});

// Space on a focused checkbox, or a screen reader, sends a click with no
// mousedown before it. Left to Obsidian, its toggle turns "[/]" into "[ ]".
describe("reading view click from the keyboard", () => {
  useFakeInputElement();

  it("cycles the task and blocks the click", () => {
    const view = readingView("- [/] doing");
    expect(view.keyboardClick(task(view.section(0, 0), "0", "/"))).toBe(true);
    expect(view.text()).toBe("- [x] doing");
  });
});

describe("reading view right-click on a task", () => {
  useFakeInputElement();

  it("shows our status menu and sets the status picked", () => {
    const view = readingView("- [ ] a\n- [ ] b");
    const menu = view.rightClick(task(view.section(0, 1), "1", ""));
    expect(menu.blocked).toBe(true);
    menu.pick("[x]");
    expect(view.text()).toBe("- [ ] a\n- [x] b");
  });

  // On a Mac, Ctrl+click is a right-click: the browser sends a mousedown with the
  // left button and Ctrl held, then a contextmenu, and no click.
  it("on a Mac Ctrl+click, changes nothing until a status is picked, then sets it", () => {
    const view = readingView("- [ ] a");
    const menu = view.macCtrlClick(task(view.section(0, 0), "0", ""));
    expect(view.text()).toBe("- [ ] a");
    expect(menu.blocked).toBe(true);
    menu.pick("[x]");
    expect(view.text()).toBe("- [x] a");
  });

  it("leaves the menu to the browser when we cannot map the task", () => {
    const view = readingView("- [/] a");
    expect(view.rightClick(task(view.section(0, 0), "0", ""))).toMatchObject({ blocked: false, items: null });
  });
});
