import assert from "node:assert/strict";
import { renderMarkdown } from "../src/timeline/markdown";

describe("markdown renderer", () => {
  it("renders plain markdown: headings, lists, tables, inline code, fenced code", () => {
    const out = renderMarkdown(
      [
        "# Title",
        "",
        "- a",
        "- b",
        "",
        "| h1 | h2 |",
        "| --- | --- |",
        "| x | y |",
        "",
        "Use `npm test` to run.",
        "",
        "```js",
        "const x = 1;",
        "```",
      ].join("\n"),
    );
    assert.ok(out.includes("<h1>Title</h1>"), `heading missing: ${out}`);
    assert.ok(out.includes("<li>a</li>"), `list missing: ${out}`);
    assert.ok(out.includes("<table>"), `table missing: ${out}`);
    assert.ok(out.includes("<code>npm test</code>"), `inline code missing: ${out}`);
    assert.ok(out.includes("<pre><code"), `fenced code missing: ${out}`);
  });

  it("closes an unclosed code fence so partial streams render completely", () => {
    const out = renderMarkdown("```js\nfoo");
    assert.ok(out.includes("<pre><code"), `code block missing: ${out}`);
    assert.ok(out.includes("</code></pre>"), `fence not closed: ${out}`);
  });

  it("returns empty output for empty and whitespace-only input", () => {
    assert.equal(renderMarkdown(""), "");
    assert.equal(renderMarkdown("   \n\t\n"), "");
  });

  it("uses the URL as link text when a remote image has empty alt text", () => {
    const out = renderMarkdown(`![](https://example.com/i.png)`);
    assert.ok(
      out.includes('<a href="https://example.com/i.png">https://example.com/i.png</a>'),
      `fallback link missing: ${out}`,
    );
    assert.ok(!/<img[\s>]/i.test(out), `img emitted for remote image: ${out}`);
  });
});
