// The Markdown export of a chat.
import assert from "node:assert/strict";
import { chatMarkdown, hasMessages, markdownFileName } from "../src/presentation/chatMarkdown.js";

describe("a chat as Markdown", () => {
  it("writes both sides and one line per tool, without output, logs or reasoning", () => {
    const text = chatMarkdown([
      { type: "user", text: "Hello", attachments: [{ name: "a.png" }] },
      { type: "thought", text: "hidden thought" },
      { type: "tool", title: "Edit `a`", status: "done", diffs: [{ path: "src/a.ts" }], rawOutput: "hidden output" },
      { type: "tool", title: "Run", status: "failed" },
      { type: "agent", text: "Done.\n\n```ts\nx\n```" },
      { type: "stderr", text: "hidden log" },
      { type: "user", text: "Thanks" },
    ], { title: "My\nchat", agent: "Echo" });
    assert.equal(text, [
      "# My chat", "## You", "Hello\n\nAttached: `a.png`", "## Echo",
      "- `` Edit `a` `` changed `src/a.ts`\n- `Run` (failed)", "Done.\n\n```ts\nx\n```", "## You", "Thanks",
    ].join("\n\n") + "\n");
  });

  it("writes a plan's markdown source when present and the checklist otherwise", () => {
    const text = chatMarkdown([
      { type: "user", text: "q" },
      { type: "plan", entries: [], markdown: "# Notes\n\n- one", markdownHtml: "<h1>Notes</h1>" },
      { type: "plan", entries: [{ content: "step", status: "pending", statusLabel: "pending" }] },
    ], { title: "t", agent: "A" });
    assert.equal(text, "# t\n\n## You\n\nq\n\n## A\n\n# Notes\n\n- one\n\n- [ ] step\n");
  });

  it("names every changed file of a structured diff, once, by its new path", () => {
    const text = chatMarkdown([
      {
        type: "tool", title: "Patch", status: "done",
        diffs: [
          { path: "src/a.ts", changes: [{ path: "src/a.ts" }, { path: "src/b.ts" }, { path: "src/a.ts" }, { path: "src/new.ts", oldPath: "src/old.ts" }, { path: "" }] },
          { path: "src/c.ts" },
        ],
      },
    ], { title: "t", agent: "A" });
    assert.equal(text, "# t\n\n## A\n\n- `Patch` changed `src/a.ts`, `src/b.ts`, `src/new.ts`, `src/c.ts`\n");
  });

  it("never cuts a surrogate pair in a file name", () => {
    assert.equal(markdownFileName("a".repeat(59) + "\u{1D538}"), "a".repeat(59) + "\u{1D538}.md");
    assert.equal(markdownFileName("a".repeat(60) + "\u{1D538}"), "a".repeat(60) + ".md");
  });

  it("offers nothing without a message, and a name every file system takes", () => {
    assert.equal(hasMessages([{ type: "notice", text: "x" }]), false);
    assert.equal(hasMessages([{ type: "user", text: "x" }]), true);
    assert.equal(markdownFileName("../Fix: a/b  ü?"), "Fix-a-b-ü.md");
    assert.equal(markdownFileName("///"), "chat.md");
  });

  it("starts a new list under a heading when a row between tools had no text", () => {
    const text = chatMarkdown([
      { type: "tool", title: "a" },
      { type: "user", text: "" },
      { type: "tool", title: "b" },
    ], { title: "t", agent: "A" });
    assert.equal(text, "# t\n\n## A\n\n- `a`\n\n## A\n\n- `b`\n");
  });
});
