import { describe, expect, it } from "vitest";
import {
  applyReadingViewClick,
  checkboxLinesShownInReadingView,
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

  it("returns null when the rendered text has a different line there, so a stale render never edits", () => {
    const rendered = "- [ ] old\n- [ ] b";
    const content = "- [ ] new\n- [ ] b";
    expect(transformCheckboxAtLine(content, 0, " ", toX, rendered)).toBeNull();
    expect(transformCheckboxAtLine(content, 1, " ", toX, rendered)).toBe("- [ ] new\n- [x] b");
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

  it("given an exact line that fails the check, falls back to counting", () => {
    const content = "- [ ] a\n- [/] b\n";
    const result = applyReadingViewClick(content, { ...click, line: 1, expectedChar: " ", fallbackIndex: 0 }, toX);
    expect(result).toBe("- [x] a\n- [/] b\n");
  });

  it("given an exact line from a stale render, falls back to counting", () => {
    const content = "- [ ] a\n- [ ] b\n";
    const stale = { line: 0, renderedText: "- [ ] zzz\n- [ ] b\n", expectedChar: " ", fallbackIndex: 1 };
    expect(applyReadingViewClick(content, stale, toX)).toBe("- [ ] a\n- [x] b\n");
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

  it("given an exact line but no rendered status, does not trust the line and counts instead", () => {
    const content = "- [ ] a\n- [ ] b\n";
    expect(applyReadingViewClick(content, { ...click, line: 1, fallbackIndex: 0 }, toX)).toBe("- [x] a\n- [ ] b\n");
  });
});
