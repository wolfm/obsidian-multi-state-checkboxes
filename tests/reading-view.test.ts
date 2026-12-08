import { describe, expect, it } from "vitest";
import {
  applyReadingViewClick,
  checkboxLinesShownInReadingView,
  isCodeFenceLine,
  sourceLineFromDataLine,
  taskCharFromDataTask,
  transformCheckboxAtLine,
  transformNthCheckboxInContent,
} from "../main";

// Reading view used to find the clicked checkbox by counting rendered checkboxes
// and editing the Nth checkbox line in the file. Anything that renders differently
// from the source shifted that count, so the wrong line changed. These tests cover
// the exact mapping (section start + data-line) and the safer count we fall back to.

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
});

describe("checkboxLinesShownInReadingView", () => {
  const shown = (content: string) => checkboxLinesShownInReadingView(content.split("\n"));

  it("lists plain, nested, ordered and blockquote checkbox lines", () => {
    expect(shown("- [ ] a\n    - [x] b\n1. [ ] c\n> - [ ] d\n>> - [ ] e")).toEqual([0, 1, 2, 3, 4]);
  });

  it("skips lines inside YAML frontmatter", () => {
    expect(shown("---\ntodo:\n  - [ ] not a task\n---\n- [ ] a")).toEqual([4]);
  });

  it("does not treat a --- that never closes as frontmatter", () => {
    expect(shown("---\n- [ ] a")).toEqual([1]);
  });

  it("skips lines inside backtick and tilde fenced code blocks", () => {
    expect(shown("```\n- [ ] x\n```\n- [ ] a\n~~~md\n- [ ] y\n~~~\n- [ ] b")).toEqual([3, 7]);
  });

  it("only closes a fence with the same character and at least the same length", () => {
    expect(shown("````\n- [ ] x\n```\n~~~\n- [ ] y\n````\n- [ ] a")).toEqual([6]);
  });

  it("skips fenced code inside a callout", () => {
    expect(shown("> [!note]\n> ```\n> - [ ] x\n> ```\n> - [ ] a")).toEqual([4]);
    expect(shown("> [!note]\n> ```\n> - [ ] x\n> ```\n- [ ] y")).toEqual([4]);
  });

  it("only ends frontmatter at ---, like Obsidian does", () => {
    expect(shown("---\na: 1\n...\n- [ ] a\n---\n- [ ] b")).toEqual([5]);
  });

  it("does not close a fence on a line with text after the fence characters", () => {
    expect(shown("```\n- [ ] x\n``` text\n- [ ] y\n```\n- [ ] a")).toEqual([5]);
  });

  it("sees a fence that opens on a list item line, and its indented closer", () => {
    expect(shown("- ```\n  - [ ] fake\n  ```\n- [ ] real")).toEqual([3]);
    expect(shown("1. ```\n   - [ ] fake\n   ```\n- [ ] real")).toEqual([3]);
    expect(shown("> - ```\n>   - [ ] fake\n>   ```\n> - [ ] real")).toEqual([3]);
  });

  it("ends a fence inside a list item when a less indented line ends the item", () => {
    expect(shown("- ```\n  - [ ] fake\n- [ ] real")).toEqual([2]);
  });

  it("does not take a one-line ```code``` as a fence, a backtick in the info string rules it out", () => {
    expect(shown("```foo```\n- [ ] a\n- [ ] b")).toEqual([1, 2]);
    expect(shown("```foo```\n- [ ] a\n- [ ] b\n```js\nx\n```\n- [ ] c")).toEqual([1, 2, 6]);
    expect(shown("```x```\n- [ ] a\n```\n- [ ] b")).toEqual([1]);
  });

  it("allows a backtick in the info string of a tilde fence", () => {
    expect(shown("~~~a`b\n- [ ] x\n~~~\n- [ ] a")).toEqual([3]);
  });

  it("does not close a top-level fence with a quoted fence line", () => {
    expect(shown("```\n> ```\n- [ ] a\n```\n- [ ] b")).toEqual([4]);
  });

  it("ends a fence inside a blockquote when the blockquote ends", () => {
    expect(shown("> ```\n\n- [ ] a\n```\n- [ ] b")).toEqual([2]);
    expect(shown("> ```\n- [ ] a\n```\n- [ ] b")).toEqual([1]);
  });

  it("treats four or more spaces of indent as indented code, not a fence", () => {
    expect(shown("    ```\n\n- [ ] a\n```\n- [ ] b")).toEqual([2]);
    expect(shown("```\n- [ ] x\n    ```\n- [ ] y\n```\n- [ ] a")).toEqual([5]);
  });
});

describe("isCodeFenceLine", () => {
  it("is true for a fence line, also inside a blockquote", () => {
    expect(isCodeFenceLine("```tasks")).toBe(true);
    expect(isCodeFenceLine("~~~dataview")).toBe(true);
    expect(isCodeFenceLine("> ```tasks")).toBe(true);
  });

  it("is false for list, callout and indented-code lines", () => {
    expect(isCodeFenceLine("- [ ] a")).toBe(false);
    expect(isCodeFenceLine("- ```")).toBe(false);
    expect(isCodeFenceLine("> [!note]")).toBe(false);
    expect(isCodeFenceLine("    ```")).toBe(false);
  });
});

describe("transformNthCheckboxInContent, counting like reading view does", () => {
  it("given a fenced code block above, when the first rendered checkbox is clicked, then the task after the block changes", () => {
    const content = "```\n- [ ] x\n```\n- [ ] after\n";
    expect(transformNthCheckboxInContent(content, 0, toX)).toBe("```\n- [ ] x\n```\n- [x] after\n");
  });

  it("given a callout task above, counts it, so the later task is still the one that changes", () => {
    const content = "> [!note]\n> - [ ] a\n\n- [ ] b\n";
    expect(transformNthCheckboxInContent(content, 1, toX)).toBe("> [!note]\n> - [ ] a\n\n- [x] b\n");
  });

  it("does not count checkbox-looking lines in frontmatter", () => {
    const content = "---\nlist:\n- [ ] meta\n---\n- [ ] a\n";
    expect(transformNthCheckboxInContent(content, 0, toX)).toBe("---\nlist:\n- [ ] meta\n---\n- [x] a\n");
  });

  it("given a fence opened on a list item line, changes the real task and not the line inside the code block", () => {
    const content = "- ```\n  - [ ] fake\n  ```\n- [ ] real";
    expect(transformNthCheckboxInContent(content, 0, toX, " ")).toBe("- ```\n  - [ ] fake\n  ```\n- [x] real");
  });

  it("given a one-line ```code``` above, the first rendered checkbox is still the first task", () => {
    const content = "```foo```\n- [ ] a\n- [ ] b\n```js\nx\n```\n- [ ] c\n";
    expect(transformNthCheckboxInContent(content, 0, toX, " ")).toBe(
      "```foo```\n- [x] a\n- [ ] b\n```js\nx\n```\n- [ ] c\n",
    );
  });

  it("given a quoted fence that ends with its blockquote, changes the task right after it", () => {
    const content = "> ```\n\n- [ ] a\n```\n- [ ] b";
    expect(transformNthCheckboxInContent(content, 0, toX, " ")).toBe("> ```\n\n- [x] a\n```\n- [ ] b");
  });

  it("leaves the content alone when the counted line has a different status than the rendered one", () => {
    const content = "- [ ] a\n- [/] b\n";
    expect(transformNthCheckboxInContent(content, 1, toX, " ")).toBe(content);
    expect(transformNthCheckboxInContent(content, 1, toX, "/")).toBe("- [ ] a\n- [x] b\n");
  });
});

describe("applyReadingViewClick", () => {
  const click = { line: null, renderedText: null, expectedChar: null, fallbackIndex: null };

  it("given an exact line, edits that line even when counting would pick another one", () => {
    // Long notes render lazily, so the DOM index can be 0 while the task is far down.
    const content = "- [ ] a\n- [ ] b\n- [ ] c\n";
    const result = applyReadingViewClick(content, { ...click, line: 2, expectedChar: " ", fallbackIndex: 0 }, toX);
    expect(result).toBe("- [ ] a\n- [ ] b\n- [x] c\n");
  });

  it("given an exact line that fails the check, changes nothing instead of counting", () => {
    const content = "- [ ] a\n- [/] b\n";
    const result = applyReadingViewClick(content, { ...click, line: 1, expectedChar: " ", fallbackIndex: 0 }, toX);
    expect(result).toBe(content);
  });

  it("given a stale render, changes nothing, even though counting would find a task with the same status", () => {
    // Someone inserted "new" at the top before reading view re-rendered. The DOM index is stale too.
    const content = "- [ ] new\n- [ ] a\n- [ ] b";
    const stale = { line: 0, renderedText: "- [ ] a\n- [ ] b", expectedChar: " ", fallbackIndex: 0 };
    expect(applyReadingViewClick(content, stale, toX)).toBe(content);
  });

  it("given a heading embed excerpt, changes nothing in the embedded note", () => {
    const content = "- [ ] meds\n## Evening\n- [ ] meds";
    const embed = { line: 0, renderedText: "- [ ] meds", expectedChar: " ", fallbackIndex: null };
    expect(applyReadingViewClick(content, embed, toX)).toBe(content);
  });

  it("given no exact line, counts", () => {
    const content = "- [ ] a\n- [ ] b\n";
    expect(applyReadingViewClick(content, { ...click, fallbackIndex: 1 }, toX)).toBe("- [ ] a\n- [x] b\n");
  });

  it("given nothing it can trust, such as an embed it cannot resolve, changes nothing", () => {
    const content = "- [ ] a\n- [ ] b\n";
    expect(applyReadingViewClick(content, click, toX)).toBe(content);
    expect(applyReadingViewClick(content, { ...click, line: 0, expectedChar: "/" }, toX)).toBe(content);
  });

  it("given an exact line but no rendered status, changes nothing", () => {
    const content = "- [ ] a\n- [ ] b\n";
    expect(applyReadingViewClick(content, { ...click, line: 1, fallbackIndex: 0 }, toX)).toBe(content);
  });
});

describe("applyReadingViewClick without a section mapping", () => {
  // Without a section mapping we have no exact line. We used to count rendered
  // checkboxes then, but the count kept getting fences, comments and indented
  // code wrong, and a wrong count edits the wrong task. Now such a click changes
  // nothing. fallbackIndex is the DOM index the clicked checkbox had.
  const noMapping = { line: null, renderedText: null, expectedChar: " " };

  it("changes nothing for a task after a fence on a list item that holds a quoted task", () => {
    const content = "- ```\n  > - [ ] fake\n  ```\n- [ ] real";
    expect(applyReadingViewClick(content, { ...noMapping, fallbackIndex: 0 }, toX)).toBe(content);
  });

  it("changes nothing when HTML comments hold backticks that look like fences", () => {
    const content = "<!--\n```\n-->\n- [ ] A\n<!--\n```\n-->\n- [ ] B";
    expect(applyReadingViewClick(content, { ...noMapping, fallbackIndex: 0 }, toX)).toBe(content);
  });

  it("changes nothing for a task after an indented code block that holds a quoted task", () => {
    const content = "    > - [ ] fake\n\n- [ ] real";
    expect(applyReadingViewClick(content, { ...noMapping, fallbackIndex: 0 }, toX)).toBe(content);
  });

  it("changes nothing in a plain list either", () => {
    const content = "- [ ] a\n- [ ] b\n";
    expect(applyReadingViewClick(content, { ...noMapping, fallbackIndex: 1 }, toX)).toBe(content);
  });
});
