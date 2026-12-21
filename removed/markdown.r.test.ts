// Extracted from ./markdown.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import assert from "node:assert/strict";
import { renderMarkdown } from "../src/timeline/markdown";

describe("markdown renderer", () => {

  it("drops raw HTML: <script> and onerror= payloads are absent from output", () => {
    const out = renderMarkdown(
      `before <script>alert(1)</script> after\n\n<img src=x onerror=alert(1)>`,
    );
    assert.ok(!out.includes("<script"), `script leaked: ${out}`);
    assert.ok(!out.includes("onerror"), `onerror leaked: ${out}`);
    assert.ok(out.includes("before"), `surviving text missing: ${out}`);
  });

  it("downgrades javascript: link URLs to plain text", () => {
    const out = renderMarkdown(`[click me](javascript:alert(1)) and [ok](https://example.com)`);
    assert.ok(!out.includes("javascript:"), `javascript: leaked: ${out}`);
    assert.ok(!out.includes('href="javascript'), `javascript href leaked: ${out}`);
    assert.ok(out.includes("click me"), `link text dropped: ${out}`);
    assert.ok(out.includes('href="https://example.com"'), `safe link missing: ${out}`);
  });
});
