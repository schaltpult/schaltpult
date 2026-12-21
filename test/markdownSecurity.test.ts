import assert from "node:assert/strict";
import { renderMarkdown } from "../src/timeline/markdown";
import { createTimelineReducer } from "../src/timeline/reducer";
import { assertSafeHtml } from "./mocks/safeHtml";

describe("markdown security", () => {
  it("renders rejected image alt text as escaped text, never an active tag (T-1-08/T-1-13)", () => {
    const out = renderMarkdown(`![<img src=x onerror=alert(1)>](javascript:foo)`);
    // The label survives as text but cannot create an HTML tag.
    assert.ok(!/<img[\s>]/i.test(out), `active img tag leaked: ${out}`);
    assert.ok(!/onerror\s*=/i.test(out.replace(/&lt;[^&]*&gt;/g, "")), `event attr leaked: ${out}`);
    assert.ok(out.includes("&lt;img"), `escaped label text missing: ${out}`);
    assertSafeHtml(out, "rejected image alt");
  });

  it("rejects mailto and other formerly accepted out-of-policy URL schemes", () => {
    for (const md of [
      `[mail me](mailto:a@b.example)`,
      `[local](/relative/path)`,
      `[frag](#section)`,
      `[proto-rel](//evil.example/x)`,
    ]) {
      const out = renderMarkdown(md);
      assert.ok(!/href\s*=/i.test(out), `forbidden href emitted for ${md}: ${out}`);
      assertSafeHtml(out, md);
    }
  });

  it("accepts absolute HTTP and HTTPS links and renders remote images as links", () => {
    const out = renderMarkdown(
      `[a](http://example.com/a) [b](https://example.com/b) ![i](https://example.com/i.png)`,
    );
    assert.ok(out.includes('href="http://example.com/a"'), `http link missing: ${out}`);
    assert.ok(out.includes('href="https://example.com/b"'), `https link missing: ${out}`);
    assert.ok(out.includes('href="https://example.com/i.png"'), `https image link missing: ${out}`);
    assert.ok(!/<img[\s>]/i.test(out), `remote image became an img tag: ${out}`);
    assertSafeHtml(out, "positive controls");
  });

  it("keeps tag-looking, quoted, entity and bracket label text in text context", () => {
    const cases = [
      `![<img src=x onerror=alert(1)>](javascript:foo)`,
      `!["onmouseover=alert(1)](javascript:foo)`,
      `!['quoted' & <b>bold</b>](javascript:foo)`,
      `![[nested [brackets]]](javascript:foo)`,
      `![](javascript:foo)`,
      `![alt]( )`,
    ];
    for (const md of cases) {
      const out = renderMarkdown(md);
      assertSafeHtml(out, md);
      // No payload text may create an executable element or attribute.
      assert.ok(!/<img[\s>]/i.test(out.replace(/&lt;[^&]*&gt;/g, "")), `tag created for ${md}: ${out}`);
      assert.ok(!/\son[a-z]+\s*=/i.test(out.replace(/&lt;[^&]*&gt;/g, "")), `event attr for ${md}: ${out}`);
    }
  });

  it("rejects every non-http(s) scheme including encoded, mixed-case and control-character forms", () => {
    const bad = [
      `javascript:alert(1)`,
      `JaVaScRiPt:alert(1)`,
      `&#106;avascript:alert(1)`,
      `&#x6a;avascript:alert(1)`,
      `java\tscript:alert(1)`,
      `java\nscript:alert(1)`,
      ` javascript:alert(1)`,
      `data:text/html,<script>alert(1)</script>`,
      `data:image/svg+xml,<svg onload=alert(1)>`,
      `vbscript:msgbox(1)`,
      `file:///etc/passwd`,
      `command://open -a Calculator`,
      `mailto:a@b.example`,
      `tel:+15551234`,
      `ftp://example.com/f`,
      `//evil.example/x`,
      `/local/path`,
      `#fragment`,
      `?query=1`,
      `README.md`,
      ``,
    ];
    for (const href of bad) {
      for (const md of [`[x](${href})`, `![x](${href})`]) {
        const out = renderMarkdown(md);
        assertSafeHtml(out, md);
        assert.ok(!/href\s*=\s*["']?javascript/i.test(out), `js href for ${md}: ${out}`);
        assert.ok(!/\shref\s*=/i.test(out) || /href\s*=\s*["']?https?:/i.test(out), `non-policy href for ${md}: ${out}`);
      }
    }
  });

  it("keeps accepted-link attributes escaped for quotes, entities and credentials", () => {
    const out = renderMarkdown(
      [
        `[q](https://example.com/a?x="1&2')`,
        `[cred](http://user:pa%22ss@example.com/)`,
        `![alt "q" & <b>](https://example.com/i.png "ti\"tle & <i>")`,
      ].join("\n\n"),
    );
    assertSafeHtml(out, "accepted attributes");
    // Attribute values cannot break out of their quoting context.
    assert.ok(!/'\s*[a-zA-Z-]+=/.test(out), `attribute context broken: ${out}`);
  });

  it("escapes adversarial alt text and titles on accepted http/https images (T-1-08/T-1-13/T-1-20)", () => {
    const cases = [
      `!["><img src=x onerror=alert(1)>](https://ok.example/i.png)`,
      `!["onerror=alert(1)](https://ok.example/i.png)`,
      `!['a"b' & <b>bold</b>](https://ok.example/i.png)`,
      `![alt "break">](https://ok.example/i.png "ti"><svg onload=alert(1)>")`,
      `![&lt;script&gt;&#106;avascript](https://ok.example/i.png)`,
      `!["><iframe srcdoc=alert(1)>](https://ok.example/i.png "x\"><img onerror=alert(2)>")`,
    ];
    for (const md of cases) {
      const out = renderMarkdown(md);
      assertSafeHtml(out, md);
      // Exactly one link tag; alt/title payloads survive only as escaped text inside it.
      const stripped = out.replace(/<\/?p>/g, "").replace(/<a\s[^>]*>|<\/a>|<img\s[^>]*>/g, "");
      assert.ok(!/<[a-zA-Z]/.test(stripped), `payload broke out of attribute context for ${md}: ${out}`);
    }
  });

  it("keeps tool-content adversarial images safe through the full reducer pipeline", () => {
    const reducer = createTimelineReducer("c1");
    reducer.apply({ sessionUpdate: "tool_call", toolCallId: "t1", title: "T", kind: "other",
      content: { type: "text", text: `!["><img src=x onerror=alert(1)>](https://evil.example/i.png)` } });
    const item = reducer.snapshot().find((i) => i.type === "tool");
    assert.ok(item && item.type === "tool" && item.html, "tool item missing");
    assertSafeHtml(item.type === "tool" ? item.html : "", "tool html");
  });

  it("keeps nested unsafe images inside link labels and titles safe", () => {
    const out = renderMarkdown(
      `[![<img src=x onerror=alert(1)>](javascript:inner)](javascript:outer)\n\n` +
      `[ok](https://example.com/ok "![bad](javascript:t)")`,
    );
    assertSafeHtml(out, "nested labels");
    assert.ok(!/<img[\s>]/i.test(out.replace(/&lt;[^&]*&gt;/g, "")), `nested img tag: ${out}`);
  });

  it("keeps code spans and fences literal while dropping HTML around them", () => {
    const out = renderMarkdown(
      "Use `<img src=x onerror=alert(1)>` inline.\n\n```\n<img src=x onerror=alert(1)>\n```",
    );
    assert.ok(out.includes("&lt;img src=x onerror=alert(1)&gt;"), `literal code missing: ${out}`);
    assertSafeHtml(out.replace(/<pre><code[\s\S]*?<\/code><\/pre>/g, ""), "outside fences");
  });
});

// A05 (06.2-28): the coalesced presentation path must be provably safe at every
// flush — validated by the independent safe-output oracle and the direct
// renderMarkdown equivalence, never by scheduler self-comparison.
import { createPresentationScheduler, eventLoopPresentationPorts } from "../src/timeline/presentationScheduler";
import type { Envelope } from "../src/timeline/types";

describe("markdown security through the coalesced presentation scheduler", () => {
  const PAYLOAD = [
    "![<img src=x onerror=alert(1)>](javascript:foo) ",
    "<script>alert(1)</script> ",
    "\n```js\nconst x = ",
    "<img src=x onerror=alert(2)>;\n```\n",
    "[ok](https://example.com/ok) [bad](javascript:alert(3))",
  ];

  it("every flushed envelope is safe and settlement equals the direct Markdown render", async () => {
    const emitted: Envelope[] = [];
    const r = createTimelineReducer("c", {
      scheduler: createPresentationScheduler(eventLoopPresentationPorts()),
      onPresent: (env) => emitted.push(env),
    });
    for (const [i, delta] of PAYLOAD.entries()) {
      const env = r.apply({ sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: delta } });
      if (i === 0) assert.ok(env?.op.kind === "append");
      else assert.equal(env, null, "continuation chunks present through the scheduler only");
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (const env of emitted) {
      assert.ok(env.op.kind === "patch" && "html" in env.op.patch);
      assertSafeHtml(String(env.op.patch.html), `flush rev ${env.rev}`);
    }
    const item = r.snapshot()[0] as { text: string; html: string };
    assert.equal(item.text, PAYLOAD.join(""));
    assert.equal(item.html, renderMarkdown(PAYLOAD.join("")), "final html equals the direct render of the full text");
    assertSafeHtml(item.html, "settled item");
    assert.ok(item.html.includes('href="https://example.com/ok"'));
  });

  it("mid-stream flush of an unclosed fence stays safe and the boundary flush is exact", async () => {
    const emitted: Envelope[] = [];
    const r = createTimelineReducer("c", {
      scheduler: createPresentationScheduler(eventLoopPresentationPorts()),
      onPresent: (env) => emitted.push(env),
    });
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "```js\nconst y = 1;" } });
    await new Promise<void>((resolve) => setImmediate(resolve)); // mid-stream flush with an open fence
    for (const env of emitted) assertSafeHtml(String((env.op as { patch?: { html?: string } }).patch?.html ?? ""), "mid-stream flush");
    r.apply({ sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "\n``` tail [l](https://e.com)" } });
    r.boundary();
    const item = r.snapshot()[0] as { html: string };
    assert.equal(item.html, renderMarkdown("```js\nconst y = 1;\n``` tail [l](https://e.com)"));
    assertSafeHtml(item.html, "boundary flush");
  });
});
