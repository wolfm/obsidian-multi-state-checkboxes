import { describe, expect, it } from "vitest";
import { joinLines, splitLines, transformCheckboxAtLine } from "../main";

// These cover the reading-view path, which edits the file text directly.
// The first bug was CRLF files: every line kept a "\r" and no checkbox matched.
// Files with lone CR endings (old Mac) did not match at all either.

const toX = () => "x";
// Behaves like a real cycle, so we also check the transform gets the right char.
const cycle = (c: string) => (c === " " ? "/" : "x");

describe("transformCheckboxAtLine with different line endings", () => {
  it("changes the checkbox on the line in a file with LF line endings", () => {
    const content = "# T\n- [ ] a\n- [ ] b\n";
    expect(transformCheckboxAtLine(content, 2, " ", toX)).toBe("# T\n- [ ] a\n- [x] b\n");
  });

  it("changes the checkbox on the line in a file with CRLF line endings and keeps the CRLF", () => {
    const content = "# T\r\n- [ ] a\r\n- [ ] b\r\n";
    expect(transformCheckboxAtLine(content, 2, " ", toX)).toBe("# T\r\n- [ ] a\r\n- [x] b\r\n");
  });

  it("passes the real status char to the transform in a CRLF file", () => {
    const content = "- [ ] a\r\n- [/] b\r\n";
    expect(transformCheckboxAtLine(content, 0, " ", cycle)).toBe("- [/] a\r\n- [/] b\r\n");
    expect(transformCheckboxAtLine(content, 1, "/", cycle)).toBe("- [ ] a\r\n- [x] b\r\n");
  });

  it("keeps each line's own ending when a file mixes LF and CRLF", () => {
    const content = "- [ ] a\n- [ ] b\r\n- [ ] c\n";
    expect(transformCheckboxAtLine(content, 1, " ", toX)).toBe("- [ ] a\n- [x] b\r\n- [ ] c\n");
  });

  it("changes the last line of a CRLF file when it has no newline", () => {
    const content = "- [ ] a\r\ntext\r\n- [ ] b\r\n- [ ] c";
    expect(transformCheckboxAtLine(content, 3, " ", toX)).toBe("- [ ] a\r\ntext\r\n- [ ] b\r\n- [x] c");
  });

  it("changes the checkbox on the line in a file with lone CR line endings and keeps the CR", () => {
    const content = "# T\r- [ ] a\r- [ ] b\r";
    expect(transformCheckboxAtLine(content, 2, " ", toX)).toBe("# T\r- [ ] a\r- [x] b\r");
  });

  it("keeps each line's own ending when a file mixes LF, CRLF and lone CR", () => {
    const content = "- [ ] a\r- [ ] b\r\n- [ ] c\n- [ ] d";
    expect(transformCheckboxAtLine(content, 0, " ", toX)).toBe("- [x] a\r- [ ] b\r\n- [ ] c\n- [ ] d");
    expect(transformCheckboxAtLine(content, 1, " ", toX)).toBe("- [ ] a\r- [x] b\r\n- [ ] c\n- [ ] d");
    expect(transformCheckboxAtLine(content, 2, " ", toX)).toBe("- [ ] a\r- [ ] b\r\n- [x] c\n- [ ] d");
    expect(transformCheckboxAtLine(content, 3, " ", toX)).toBe("- [ ] a\r- [ ] b\r\n- [ ] c\n- [x] d");
  });

  it("matches the rendered text to a mixed-ending file line by line, whatever the endings", () => {
    const content = "- [ ] a\r- [ ] b\r\n- [ ] c\n";
    expect(transformCheckboxAtLine(content, 1, " ", toX, "- [ ] a\n- [ ] b\n- [ ] c\n")).toBe(
      "- [ ] a\r- [x] b\r\n- [ ] c\n",
    );
  });
});

describe("splitLines and joinLines", () => {
  it.each([
    ["empty text", ""],
    ["one line, no ending", "a"],
    ["LF", "a\nb\n"],
    ["CRLF", "a\r\nb\r\n"],
    ["lone CR", "a\rb\r"],
    ["mixed, with blank lines", "a\r\n\r\nb\r\rc\n\nd"],
  ])("gives back the exact same text after a round trip: %s", (_name, content) => {
    const { lines, endings } = splitLines(content);
    expect(joinLines(lines, endings)).toBe(content);
  });

  it("treats CRLF as one ending, not as a CR line followed by an empty LF line", () => {
    expect(splitLines("a\r\nb")).toEqual({ lines: ["a", "b"], endings: ["\r\n"] });
  });

  it("splits on lone CR and on LF too", () => {
    expect(splitLines("a\rb\nc")).toEqual({ lines: ["a", "b", "c"], endings: ["\r", "\n"] });
  });
});
