import { describe, expect, it } from "vitest";
import CheckboxStatesPlugin, {
  charLabel,
  charSlug,
  CycleDirection,
  getLineCheckboxStatusChar,
  getLineCheckboxStatusCharPos,
  setLineCheckboxStatus,
  stepCycle,
} from "../main";

describe("stepCycle", () => {
  const cycle = [" ", "/", "x"];

  it.each([
    // [name, currentChar, dir, expected]
    ["next: unchecked -> in progress", " ", CycleDirection.Next, "/"],
    ["next: in progress -> complete", "/", CycleDirection.Next, "x"],
    ["next: complete -> unchecked (wrap)", "x", CycleDirection.Next, " "],
    ["prev: complete -> in progress", "x", CycleDirection.Previous, "/"],
    ["prev: in progress -> unchecked", "/", CycleDirection.Previous, " "],
    ["prev: unchecked -> complete (wrap)", " ", CycleDirection.Previous, "x"],
    ["off-cycle next snaps to first", "-", CycleDirection.Next, " "],
    ["off-cycle prev snaps to first", "?", CycleDirection.Previous, " "],
  ])("%s", (_name, current, dir, expected) => {
    expect(stepCycle(current, cycle, dir)).toBe(expected);
  });

  it("returns current char when cycle is empty", () => {
    expect(stepCycle("x", [], CycleDirection.Next)).toBe("x");
    expect(stepCycle("x", [], CycleDirection.Previous)).toBe("x");
  });

  it("returns same char when cycle has only one entry and current is in it", () => {
    expect(stepCycle("x", ["x"], CycleDirection.Next)).toBe("x");
    expect(stepCycle("x", ["x"], CycleDirection.Previous)).toBe("x");
  });
});

describe("lineStatusChar", () => {
  it.each([
    // [name, line, expected]
    ["dash list, unchecked", "- [ ] task", " "],
    ["dash list, checked", "- [x] task", "x"],
    ["dash list, custom char", "- [/] in progress", "/"],
    ["asterisk list", "* [-] task", "-"],
    ["plus list", "+ [?] task", "?"],
    ["numbered list", "1. [x] task", "x"],
    ["indented (spaces)", "    - [/] task", "/"],
    ["indented (tabs)", "\t\t- [x] task", "x"],
    ["plain line returns null", "just text", null],
    ["heading returns null", "# heading", null],
    ["list item without checkbox returns null", "- regular item", null],
    ["empty brackets without space returns null", "- [] task", null],
    ["empty line returns null", "", null],
    ["blockquote task", "> - [ ] task", " "],
    ["callout task", "> - [x] task", "x"],
    ["nested blockquote written >>", ">> - [/] task", "/"],
    ["nested blockquote written > >", "> > - [-] task", "-"],
    ["blockquote with no space after >", ">- [x] task", "x"],
    ["indented blockquote task", "  > 1. [x] task", "x"],
    ["callout header returns null", "> [!note] title", null],
    ["blockquote text returns null", "> just a quote", null],
    // An ordered list marker is digits, then "." or ")". CommonMark stops at 9
    // digits, but Obsidian draws the checkbox for any number of them, in reading
    // view and in Live Preview.
    ["ordered list with )", "1) [ ] task", " "],
    ["ordered list with ), two digits", "10) [x] done", "x"],
    ["callout ordered list with )", "> 1) [/] task", "/"],
    ["ordered marker of 9 digits", "123456789. [x] task", "x"],
    ["ordered marker of 10 digits", "1234567890. [ ] task", " "],
    ["ordered marker of 20 digits", "12345678901234567890) [/] task", "/"],
    // A list item can start with another list item, and that one is the task.
    ["task in a list nested on the same line", "- - [ ] task", " "],
    ["ordered item holding a bullet task", "1. - [x] task", "x"],
    ["quoted list nested on the same line", "> * + [/] task", "/"],
    // A list item can also start with a quote, and the task is in that quote.
    ["task in a quote inside a list item", "- > - [ ] task", " "],
    ["task in a quote inside an ordered item", "1. > - [/] task", "/"],
    ["quoted item holding a quoted task", "> - > - [x] task", "x"],
    ["quote with no space after > inside a list item", "* >- [/] task", "/"],
    ["callout header inside a list item returns null", "- > [!note] title", null],
    ["quote text inside a list item returns null", "- > [ ] text", null],
    // GFM: whitespace or the end of the line must follow "]". U+2028 and U+2029
    // are not line endings in Markdown or CodeMirror, just text.
    ["line separator in the text", "- [ ] a b", " "],
    ["paragraph separator in the text", "- [x] a b", "x"],
    ["task with no text", "- [ ]", " "],
    ["tab after ]", "- [/]\ttask", "/"],
    ["link text returns null", "- [a](https://x.com)", null],
    ["text right after ] returns null", "- [x]done", null],
  ])("%s", (_name, line, expected) => {
    expect(getLineCheckboxStatusChar(line)).toBe(expected);
  });
});

describe("lineStatusChar on long lines that are not tasks", () => {
  // Each click and command runs the regex, so a line built to make it backtrack
  // must still be answered at once.
  it.each([
    ["many quotes", "> ".repeat(20000) + "x"],
    ["many list markers", "- ".repeat(20000) + "x"],
    ["list markers with wide gaps", "-    ".repeat(10000) + "x"],
    ["many ordered markers", "12. ".repeat(10000) + "x"],
    ["long ordered markers", "123456789012. ".repeat(5000) + "x"],
    ["a long number", "1".repeat(50000) + "x"],
    ["only spaces", " ".repeat(50000) + "x"],
    ["quotes inside list items", "- > ".repeat(10000) + "x"],
    ["list items inside quotes", "> - ".repeat(10000) + "x"],
    ["quotes inside ordered items, no spaces", "1. >".repeat(10000) + "x"],
  ])("%s", (_name, line) => {
    const start = performance.now();
    expect(getLineCheckboxStatusChar(line)).toBeNull();
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("statusCharPos", () => {
  it.each([
    // [name, line, expected]
    ["no indent", "- [ ] task", 3],
    ["asterisk", "* [x] task", 3],
    ["numbered", "1. [x] task", 4],
    ["indented 2 spaces", "  - [/] task", 5],
    ["indented 4 spaces", "    - [x] task", 7],
    ["tab indent", "\t- [ ] task", 4],
    ["plain line returns null", "no checkbox here", null],
    ["empty line returns null", "", null],
    ["blockquote", "> - [ ] task", 5],
    ["nested blockquote", "> > - [ ] task", 7],
    ["ordered with )", "1) [x] task", 4],
    ["list nested on the same line", "- - [ ] task", 5],
    ["quote inside a list item", "- > - [ ] task", 7],
  ])("%s", (_name, line, expected) => {
    expect(getLineCheckboxStatusCharPos(line)).toBe(expected);
  });

  // Reading view draws a checkbox for each task in "- [ ] - [ ] a": the second
  // one is a list inside the first one's item. The second argument picks one.
  it.each([
    // [name, line, nth, expected]
    ["first of two tasks on a line", "- [ ] - [ ] a", 0, 3],
    ["second of two tasks on a line", "- [ ] - [ ] a", 1, 9],
    ["second task, quoted and ordered", "> 1. [x] - [/] a", 1, 12],
    ["third task on a line", "- [ ] * [ ] + [x] a", 2, 15],
    ["second task, in a quote in the first one's item", "- [ ] - > - [ ] b", 1, 13],
    ["no second task when text comes first", "- [ ] a - [ ] b", 1, null],
    ["no second task on a line with one", "- [ ] a", 1, null],
  ])("%s", (_name, line, nth, expected) => {
    expect(getLineCheckboxStatusCharPos(line, nth)).toBe(expected);
  });

  it("position is consistent with lineStatusChar", () => {
    const line = "    - [/] something";
    const pos = getLineCheckboxStatusCharPos(line);
    expect(pos).not.toBeNull();
    expect(line[pos!]).toBe(getLineCheckboxStatusChar(line));
  });
});

describe("setLineStatus", () => {
  it.each([
    // [name, line, newChar, expected]
    ["toggle unchecked to checked", "- [ ] task", "x", "- [x] task"],
    ["toggle checked to unchecked", "- [x] task", " ", "- [ ] task"],
    ["change to custom char", "- [ ] task", "/", "- [/] task"],
    ["preserve indent", "    - [ ] task", "x", "    - [x] task"],
    ["preserve trailing content", "- [ ] task #tag @due", "x", "- [x] task #tag @due"],
    ["preserve numbered marker", "1. [ ] task", "x", "1. [x] task"],
    ["preserve tab indent", "\t- [ ] task", "x", "\t- [x] task"],
    ["plain line returns null", "no checkbox", "x", null],
    ["empty line returns null", "", "x", null],
    ["preserve blockquote prefix", "> - [ ] task", "x", "> - [x] task"],
    ["preserve nested callout prefix", ">> - [x] task", "/", ">> - [/] task"],
    ["preserve ) marker", "1) [ ] task", "x", "1) [x] task"],
    ["preserve nested list markers", "1. - [ ] task", "x", "1. - [x] task"],
    ["preserve a quote inside a list item", "1. > - [ ] task", "x", "1. > - [x] task"],
    ["preserve a line separator in the text", "- [ ] a b", "x", "- [x] a b"],
  ])("%s", (_name, line, newChar, expected) => {
    expect(setLineCheckboxStatus(line, newChar)).toBe(expected);
  });
});

describe("charSlug", () => {
  it.each([
    // [name, char, expected]
    ["space → 'space'", " ", "space"],
    ["lowercase letter kept", "x", "x"],
    ["uppercase letter kept (distinct from lowercase)", "X", "X"],
    ["digit kept", "5", "5"],
    ["slash → unicode", "/", "u2f"],
    ["dash → unicode", "-", "u2d"],
    ["question → unicode", "?", "u3f"],
    ["emoji-ish → unicode", "!", "u21"],
  ])("%s", (_name, char, expected) => {
    expect(charSlug(char)).toBe(expected);
  });

  it("produces unique slugs for distinct chars (no command-id collisions)", () => {
    const chars = [" ", "/", "x", "-", "?", "!", "+", "X", "0", "9"];
    const slugs = chars.map(charSlug);
    expect(new Set(slugs).size).toBe(chars.length);
  });
});

describe("charLabel", () => {
  it.each([
    // [name, char, expected]
    ["space → '[ ]'", " ", "[ ]"],
    ["x → '[x]'", "x", "[x]"],
    ["slash → '[/]'", "/", "[/]"],
    ["dash → '[-]'", "-", "[-]"],
  ])("%s", (_name, char, expected) => {
    expect(charLabel(char)).toBe(expected);
  });
});

describe("commands on the selected lines", () => {
  type CommandEditor = Parameters<CheckboxStatesPlugin["applyToEditorSelection"]>[0];

  /** Selects all of `lines`, runs a command that sets the status to `char`, and returns the lines after. */
  function setStatusOnAll(lines: string[], char: string): string[] {
    const editor = {
      listSelections: () => [{ anchor: { line: 0, ch: 0 }, head: { line: lines.length - 1, ch: 0 } }],
      getCursor: () => ({ line: 0, ch: 0 }),
      getLine: (n: number) => lines[n],
      replaceRange: (text: string, from: { line: number; ch: number }, to: { line: number; ch: number }) => {
        lines[from.line] = lines[from.line].slice(0, from.ch) + text + lines[from.line].slice(to.ch);
      },
    };
    CheckboxStatesPlugin.prototype.applyToEditorSelection.call({}, editor as unknown as CommandEditor, () => char);
    return lines;
  }

  it("changes the tasks, long ordered markers too, and leaves link text alone", () => {
    expect(setStatusOnAll(["- [ ] task", "- [a](https://x.com)", "1234567890. [ ] x"], "x")).toEqual([
      "- [x] task",
      "- [a](https://x.com)",
      "1234567890. [x] x",
    ]);
  });

  it("changes a task in a quote inside a list item", () => {
    expect(setStatusOnAll(["- > - [ ] a", "1. > - [/] b"], "x")).toEqual(["- > - [x] a", "1. > - [x] b"]);
  });
});

describe("round-trip", () => {
  it("setLineStatus output is parseable back by lineStatusChar", () => {
    const cases: Array<[string, string]> = [
      ["- [ ] task", "x"],
      ["- [x] task", "/"],
      ["    1. [/] indented numbered", "-"],
      ["\t* [-] task", " "],
    ];
    for (const [line, newChar] of cases) {
      const updated = setLineCheckboxStatus(line, newChar);
      expect(updated).not.toBeNull();
      expect(getLineCheckboxStatusChar(updated!)).toBe(newChar);
    }
  });
});
