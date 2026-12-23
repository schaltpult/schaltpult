import assert from "node:assert/strict";
import { Markdown } from "@earendil-works/pi-tui";
import { cleanLine, cleanText } from "../src/tui/sanitize.js";
import { createTheme } from "../src/tui/theme.js";

const ACTIVE = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

describe("terminal text cleaning", () => {
  const cases: [name: string, raw: string, clean: string][] = [
    ["colours and cursor moves", "a\x1b[31mb\x1b[2;5Hc", "abc"],
    ["a clipboard write", "a\x1b]52;c;aGk=\x07b", "ab"],
    ["a link with its hidden target", "\x1b]8;;http://evil.example\x1b\\text\x1b]8;;\x1b\\", "text"],
    ["device control and private strings", "a\x1bP1$r\x1b\\b\x1b_pi:c\x07c", "abc"],
    ["C1 forms", "a\x9b2Jb\x9d0;title\x9cc", "abc"],
    ["an unfinished sequence", "a\x1b]0;title", "a]0;title"],
    ["a sequence inside a sequence", "a\x1b[\x1b[31m2Jb", "a[2Jb"],
    ["carriage returns and tabs", "real\rfake\tx\r\ny", "real\nfake    x\ny"],
    ["direction overrides", "rm \u202egnp.exe\u2066", "rm gnp.exe"],
    ["a lone surrogate", "a\ud800b", "a\ufffdb"],
    ["ordinary text", "größe 日本 👩‍👩‍👧\nnext", "größe 日本 👩‍👩‍👧\nnext"],
  ];
  for (const [name, raw, clean] of cases) {
    it(`cleans ${name}`, () => { assert.equal(cleanText(raw), clean); });
  }

  it("never leaves an active character, whatever the order of removals", () => {
    const parts = ["\x1b", "[", "]", "52;", "\x07", "\x9b", "\x9d", "\\", "31m", "\u202e", "\t", "\r", "a", "\n"];
    let seed = 7;
    for (let round = 0; round < 3000; round++) {
      let text = "";
      for (let i = 0; i < 12; i++) { seed = (seed * 1103515245 + 12345) % 2147483648; text += parts[seed % parts.length]; }
      assert.doesNotMatch(cleanText(text), ACTIVE, JSON.stringify(text));
    }
  });

  it("stays linear on input made to be slow", () => {
    const started = performance.now();
    cleanText("\x1b]".repeat(200_000));
    cleanText("\x1b[".repeat(200_000));
    assert.ok(performance.now() - started < 3000);
  });

  it("keeps one line for one-line places", () => {
    assert.equal(cleanLine(" a\n b\r\nc "), "a b c");
  });

  it("does not let a Markdown entity decode to a control character", () => {
    const text = cleanText("x &#27;[2J &#x1b;]52;c;aGk=&#7; &#x202e;y");
    const lines = new Markdown(text, 0, 0, createTheme({}).markdown, undefined, { renderLatex: false }).render(100).join("\n");
    assert.match(lines, /&#27;\[2J/);
    assert.doesNotMatch(lines.replace(/\x1b\[[\d;]*m/g, "").replace(/\n/g, ""), ACTIVE);
  });

  it("links only to http and https, and shows the target", () => {
    const render = (source: string): string => new Markdown(cleanText(source), 0, 0, createTheme({}).markdown, undefined, { renderLatex: false }).render(100).join("\n");
    assert.match(render("[docs](https://example.com/a)"), /https:\/\/example\.com\/a/);
    assert.doesNotMatch(render("[docs](file:///etc/passwd)"), /\x1b\]8;;file/);
    assert.doesNotMatch(render("[docs](javascript:alert(1))"), /\x1b\]8;;javascript/);
  });

  it("uses no colour when NO_COLOR is set", () => {
    assert.equal(createTheme({ NO_COLOR: "1" }).error("x"), "x");
    assert.equal(createTheme({}).error("x"), "\x1b[31mx\x1b[39m");
  });
});
