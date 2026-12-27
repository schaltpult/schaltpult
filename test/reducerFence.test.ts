import assert from "node:assert/strict";
import { createV1TimelineReducer } from "./support/v1Updates.js";
import { renderMarkdown } from "../src/timeline/markdown";

const agentHtml = (text: string, messageId = "m1"): string => {
  const reducer = createV1TimelineReducer("c");
  reducer.apply({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } });
  const item = reducer.snapshot().find((i) => i.type === "agent");
  assert.ok(item && item.type === "agent", "agent row missing");
  return item.html;
};

const countPre = (html: string): number => html.split("<pre><code").length - 1;

describe("reducer markdown fences follow CommonMark without a fence helper", () => {
  it("adds no stray code block after a complete four-backtick block containing a three-backtick line", () => {
    const text = "````md\n```js\n````\ndone";
    const html = agentHtml(text);
    assert.equal(html, renderMarkdown(text));
    assert.equal(countPre(html), 1, `stray code block added: ${html}`);
    assert.ok(html.includes("<p>done</p>"), `trailing paragraph missing: ${html}`);
  });

  it("adds no stray code block after a line starting with inline triple backticks", () => {
    const text = "```npm test``` runs it\n\nafter";
    const html = agentHtml(text);
    assert.equal(html, renderMarkdown(text));
    assert.equal(countPre(html), 0, `stray code block added: ${html}`);
    assert.ok(html.includes("<code>npm test</code> runs it"), `inline code lost: ${html}`);
  });

  it("renders an unfinished streaming fence as an open (closed-in-output) code block", () => {
    const r = createV1TimelineReducer("c");
    const first = r.apply({ sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "```js\nfoo" } });
    const item = first?.op.kind === "append" ? (first.op.item as { html: string }) : undefined;
    assert.ok(item, "append op");
    assert.ok(item.html.includes('<pre><code class="language-js">'), `unfinished fence not rendered as code: ${item.html}`);
    assert.ok(item.html.includes("foo"), `fence content missing: ${item.html}`);
    assert.ok(item.html.includes("</code></pre>"), `output code block not closed: ${item.html}`);
  });

  it("follows fence length for an unfinished four-backtick block containing three backticks", () => {
    const text = "````md\n```js\nfoo";
    const html = agentHtml(text);
    assert.equal(html, renderMarkdown(text));
    assert.equal(countPre(html), 1, `unexpected code blocks: ${html}`);
    assert.ok(html.includes("```js\nfoo"), `inner fence line was not kept inside the block: ${html}`);
  });

  it("follows fence character for an unfinished tilde block", () => {
    const text = "~~~js\nfoo";
    const html = agentHtml(text);
    assert.equal(html, renderMarkdown(text));
    assert.equal(countPre(html), 1, `unexpected code blocks: ${html}`);
    assert.ok(html.includes('<pre><code class="language-js">'), `tilde fence not rendered as code: ${html}`);
  });
});
