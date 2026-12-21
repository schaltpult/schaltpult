// 52-WR-03, moved by 2D and cleaned in 5A: the chat head no longer carries a
// status line or a health bar. Status sentences are bar messages under the key
// of their source, set through `shell.messages` (the adapter is gone); the bar
// owns tone, dismissal and the announcement. The old head-bar expectations
// changed location only.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { MessageCode, UserMessage } from "../src/messages/model.js";
import { statusMessage, type StatusSpec } from "../src/webview/legacyMessages.js";
import { findAll, loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";
import { barButton, barEntries, barLine, messageBar } from "./support/messageBarDom.js";

type ShellLike = {
  messages: {
    set(message: UserMessage): void;
    clear(key: string): void;
    entries(): { key: string; severity: string; lifetime: string }[];
  };
  setSelection(selection: { t: "conversation"; chatId: string } | undefined, title?: string): void;
};

function create(dismissed?: string[]): { ctx: ReturnType<typeof minimalContext>; shell: ShellLike } {
  const ctx = minimalContext();
  const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webapp/shell.js")) as {
    createShell(args: { root: Element; on: Record<string, unknown> }): ShellLike;
  };
  const on = {
    messages: {
      projectId: () => "p1",
      projectName: () => "Project One",
      chatTitle: (chatId: string) => (chatId === "c1" ? "First chat" : undefined),
      childName: () => undefined,
      onDetails: () => undefined,
      onDismiss: (message: { key: string }) => { dismissed?.push(message.key); },
      onOpenChange: () => undefined,
      onChange: () => undefined,
    },
  };
  return { ctx, shell: createShell({ root: ctx.root, on }) };
}

/** One status sentence as the caller composes it now (a catalog code and its key). */
const status = (key: string, code: MessageCode, text: string, extra: Partial<StatusSpec> = {}): UserMessage =>
  statusMessage({ key, code, text, ...extra }, 1);

/** The keys of the bar's live entries as a main-realm array (the shell runs in a vm context). */
const keys = (shell: ShellLike): string[] => Array.from(shell.messages.entries(), (entry) => entry.key);

const byId = (root: Element, id: string): Element => {
  const found = root.find((node) => node.id === id);
  assert.ok(found, `missing #${id}`);
  return found;
};

describe("the one message bar (52-WR-03, 2D)", () => {
  it("mounts the bar as the last child of the shell root and drops the head status line", () => {
    const { ctx } = create();
    assert.equal(ctx.root.children.at(-1)!.dataset.role, "message-bar", "the bar is the last row");
    assert.equal(ctx.root.find((node) => node.id === "chat-status"), undefined);
    assert.equal(ctx.root.find((node) => node.id === "chat-health"), undefined);
    assert.equal(ctx.root.find((node) => node.id === "tab-notices"), undefined);
    assert.ok(byId(ctx.root, "chat-region-head"), "the head keeps its title row");
  });

  it("shows a short status on the bar's line under its source key", () => {
    const { ctx, shell } = create();
    shell.messages.set(status("status:sending", "delivery.sending", "Sending…"));
    assert.deepEqual(barLine(ctx.root), { scope: "App · ", text: "Sending…" });
    assert.deepEqual(keys(shell), ["status:sending"]);
  });

  it("renders every tone with the bar's severity glyph", () => {
    const { ctx, shell } = create();
    for (const kind of ["info", "warning", "error"] as const) {
      shell.messages.set(status("status:tone", "overview.announcement", `${kind} sentence`, { severity: kind, lifetime: "sticky" }));
      assert.equal(barLine(ctx.root)?.text, `${kind} sentence`);
      const glyph = findAll(messageBar(ctx.root)!, "mbar-glyph")[0]!;
      assert.equal(glyph.dataset.severity, kind);
      assert.equal(glyph.children[0]!.tag, "svg");
      assert.ok(glyph.children[0]!.children.length > 0, `${kind} glyph shape mounted`);
    }
  });

  it("takes severity and lifetime from the catalog code and lets a newer sentence of one key replace in place", () => {
    const { shell } = create();
    shell.messages.set(status("status:reconnecting", "connection.reconnecting", "Reconnecting…"));
    shell.messages.set(status("status:unreachable", "connection.unreachable", "Server unreachable — retrying…"));
    const [reconnecting, unreachable] = shell.messages.entries();
    assert.deepEqual([reconnecting!.severity, reconnecting!.lifetime], ["info", "sticky"]);
    assert.deepEqual([unreachable!.severity, unreachable!.lifetime], ["warning", "sticky"], "the catalog entry, not the old tone");
    shell.messages.set(status("status:reconnecting", "connection.reconnecting", "Reconnecting…"));
    assert.equal(shell.messages.entries().length, 2, "the same key does not add an entry");
  });

  it("offers the bar's dismissal only on dismissible entries and reports the entry's key", () => {
    const dismissed: string[] = [];
    const { ctx, shell } = create(dismissed);
    shell.messages.set(status("status:reconnecting", "connection.reconnecting", "Reconnecting…"));
    assert.equal(barButton(ctx.root, "Dismiss"), undefined, "a condition without a dismissal has no control");

    shell.messages.set(status("status:line", "overview.announcement", "generic", { severity: "warning", lifetime: "sticky" }));
    const dismiss = findAll(messageBar(ctx.root)!, "mbar-dismiss")[0]!;
    assert.equal(dismiss.getAttribute("aria-label"), "Dismiss");
    dismiss.click();
    assert.deepEqual(dismissed, ["status:line"]);
    assert.deepEqual(keys(shell), ["status:reconnecting"]);
  });

  it("clears by key, never by text, and leaves no entry behind", () => {
    const { ctx, shell } = create();
    shell.messages.set(status("status:loading", "chat.loading", "Loading conversation…"));
    shell.messages.set(status("status:sending", "delivery.sending", "Sending…"));
    shell.messages.clear("status:loading");
    assert.deepEqual(keys(shell), ["status:sending"]);
    shell.messages.clear("status:sending");
    assert.equal(barLine(ctx.root), undefined, "the line is quiet again");
    shell.messages.set(status("status:a", "overview.announcement", "one", { lifetime: "sticky" }));
    shell.messages.set(status("status:b", "overview.announcement", "two", { lifetime: "sticky" }));
    shell.messages.clear("status:a");
    shell.messages.clear("status:b");
    assert.deepEqual(keys(shell), []);
  });

  it("scopes a chat sentence to the presented conversation and labels other chats", () => {
    const { ctx, shell } = create();
    shell.setSelection({ t: "conversation", chatId: "c1" }, "First chat");
    shell.messages.set(status("status:sending", "delivery.sending", "Sending…", { scope: { kind: "chat", chatId: "c1" } }));
    assert.deepEqual(barLine(ctx.root), { scope: "", text: "Sending…" }, "no label for the chat in view");
    shell.setSelection({ t: "conversation", chatId: "c2" }, "Second chat");
    assert.equal(barLine(ctx.root), undefined, "the message of a chat that is not in view leaves the line");
    assert.deepEqual(barEntries(ctx.root), ["Chat First chat · Sending…"], "and stays in the list under its chat");
  });
});
