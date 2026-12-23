import assert from "node:assert/strict";
import { renderMarkdown } from "../src/timeline/markdown";
import { assertSafeHtml } from "./mocks/safeHtml";

describe("markdown raw HTML is shown as escaped literal text", () => {
  it("escapes a script tag and its contents", () => {
    for (const md of [`<script>alert("x")</script>`, `hello <script>alert("x")</script> world`]) {
      const out = renderMarkdown(md);
      assertSafeHtml(out, md);
      assert.ok(!out.includes("<script"), `live script tag: ${out}`);
      assert.ok(out.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"), `escaped script missing: ${out}`);
    }
  });

  it("escapes an img tag with an onerror attribute", () => {
    const out = renderMarkdown(`<img src=x onerror="alert('x')">`);
    assertSafeHtml(out, "img onerror");
    assert.ok(!/<img[\s>]/i.test(out), `live img tag: ${out}`);
    assert.ok(
      out.includes("&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;"),
      `escaped img missing: ${out}`,
    );
  });

  it("escapes quoted attributes on inline tags", () => {
    const out = renderMarkdown(`a <span title="x > y" data-v='q"r'>t</span> b`);
    assertSafeHtml(out, "quoted attributes");
    assert.ok(!/<span[\s>]/i.test(out), `live span tag: ${out}`);
    assert.ok(
      out.includes("&lt;span title=&quot;x &gt; y&quot; data-v=&#39;q&quot;r&#39;&gt;"),
      `escaped tag missing: ${out}`,
    );
    assert.ok(out.includes("&lt;/span&gt;"), `escaped closing tag missing: ${out}`);
  });

  it("shows block-level HTML with readable line breaks", () => {
    const out = renderMarkdown(`<div>\nline1\n<b>bold</b>\nline2\n</div>`);
    assertSafeHtml(out, "block HTML");
    assert.ok(!/<div[\s>]/i.test(out), `live div tag: ${out}`);
    assert.ok(!/<b[\s>]/i.test(out), `live b tag: ${out}`);
    assert.ok(
      out.includes("&lt;div&gt;<br>line1<br>&lt;b&gt;bold&lt;/b&gt;<br>line2<br>&lt;/div&gt;"),
      `block lines lost or live markup leaked: ${out}`,
    );
    const details = renderMarkdown(`<details>\n<summary>Title</summary>\nBody\n</details>`);
    assertSafeHtml(details, "details block");
    assert.ok(!/<details[\s>]/i.test(details), `live details tag: ${details}`);
    assert.ok(details.includes("&lt;details&gt;<br>&lt;summary&gt;Title&lt;/summary&gt;<br>Body<br>&lt;/details&gt;"), details);
  });

  it("shows comments as escaped literal text", () => {
    const out = renderMarkdown(`<!-- secret comment -->`);
    assertSafeHtml(out, "comment");
    assert.ok(!out.includes("<!--"), `live comment: ${out}`);
    assert.ok(out.includes("&lt;!-- secret comment --&gt;"), `escaped comment missing: ${out}`);
  });

  it("keeps text between inline tags exactly once", () => {
    const out = renderMarkdown(`before <b>middle</b> after`);
    assertSafeHtml(out, "inline tags");
    assert.ok(out.includes("before &lt;b&gt;middle&lt;/b&gt; after"), `unexpected output: ${out}`);
    assert.equal(out.split("middle").length - 1, 1, `text repeated or lost: ${out}`);
  });

  it("keeps text between block tags exactly once", () => {
    const out = renderMarkdown(`<div>alpha\n<span>beta</span>\ngamma</div>`);
    assertSafeHtml(out, "block text");
    for (const word of ["alpha", "beta", "gamma"]) {
      assert.equal(out.split(word).length - 1, 1, `${word} repeated or lost: ${out}`);
    }
  });

  it("escapes the raw contents of an inline raw-block tag", () => {
    const out = renderMarkdown(`text <script>if (a < b && c > d) x = '&';</script> more`);
    assertSafeHtml(out, "inline script");
    assert.ok(!/<script[\s>]/i.test(out), `live script: ${out}`);
    assert.ok(
      out.includes("&lt;script&gt;if (a &lt; b &amp;&amp; c &gt; d) x = &#39;&amp;&#39;;&lt;/script&gt;"),
      `raw block contents not escaped: ${out}`,
    );
  });

  it("does not double-escape text or entities", () => {
    assert.equal(renderMarkdown(`a & b < c`), "<p>a &amp; b &lt; c</p>\n");
    assert.equal(renderMarkdown(`&lt;tag&gt;`), "<p>&lt;tag&gt;</p>\n");
    const tag = renderMarkdown(`<b>bold</b>`);
    assert.equal(tag, "<p>&lt;b&gt;bold&lt;/b&gt;</p>\n");
    assert.ok(!tag.includes("&amp;lt;"), `tag double-escaped: ${tag}`);
  });
});
