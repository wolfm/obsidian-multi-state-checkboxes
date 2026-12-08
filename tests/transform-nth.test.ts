import { describe, expect, it } from "vitest";
import { transformNthCheckboxInContent } from "../main";

// These cover the reading-view path, which edits the file text directly.
// The bug was CRLF files: every line kept a "\r" and no checkbox matched.

const toX = () => "x";
// Behaves like a real cycle, so we also check the transform gets the right char.
const cycle = (c: string) => (c === " " ? "/" : "x");

describe("transformNthCheckboxInContent", () => {
  it("changes the Nth checkbox in a file with LF line endings", () => {
    const content = "# T\n- [ ] a\n- [ ] b\n";
    expect(transformNthCheckboxInContent(content, 1, toX)).toBe("# T\n- [ ] a\n- [x] b\n");
  });

  it("changes the Nth checkbox in a file with CRLF line endings and keeps the CRLF", () => {
    const content = "# T\r\n- [ ] a\r\n- [ ] b\r\n";
    expect(transformNthCheckboxInContent(content, 1, toX)).toBe("# T\r\n- [ ] a\r\n- [x] b\r\n");
  });

  it("passes the real status char to the transform in a CRLF file", () => {
    const content = "- [ ] a\r\n- [/] b\r\n";
    expect(transformNthCheckboxInContent(content, 0, cycle)).toBe("- [/] a\r\n- [/] b\r\n");
    expect(transformNthCheckboxInContent(content, 1, cycle)).toBe("- [ ] a\r\n- [x] b\r\n");
  });

  it("keeps each line's own ending when a file mixes LF and CRLF", () => {
    const content = "- [ ] a\n- [ ] b\r\n- [ ] c\n";
    expect(transformNthCheckboxInContent(content, 1, toX)).toBe("- [ ] a\n- [x] b\r\n- [ ] c\n");
  });

  it("counts checkboxes across CRLF lines and a last line with no newline", () => {
    const content = "- [ ] a\r\ntext\r\n- [ ] b\r\n- [ ] c";
    expect(transformNthCheckboxInContent(content, 2, toX)).toBe("- [ ] a\r\ntext\r\n- [ ] b\r\n- [x] c");
  });

  it("returns the content unchanged when the index is past the last checkbox", () => {
    const content = "- [ ] a\r\n";
    expect(transformNthCheckboxInContent(content, 5, toX)).toBe(content);
  });

  it("returns the content unchanged when the transform keeps the same character", () => {
    const content = "- [x] a\r\n";
    expect(transformNthCheckboxInContent(content, 0, toX)).toBe(content);
  });
});
