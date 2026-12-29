// Messages refactor 3B, VS Code host: the intent boundary in handleIntent, the
// native-notification wiring on the panel's MessageCenter, and the Details action.
// The host is the real compiled panel on panelHostHarness.
import assert from "node:assert/strict";
import type { UserMessage } from "../src/messages/model.js";
import { createNativeMessagePort, type NativeMessageContext, type NativeMessagePort } from "../src/vscode/nativeMessages.js";
import { PANEL_LOG_PREFIX, panelLogLine } from "../src/vscode/panelLog.js";
import { messageActionMissingLog } from "../src/messages/messageActions.js";
import { loadHostPanel, startChat, waitUntil } from "./support/panelHostHarness.js";

const setFrames = (posts: Record<string, unknown>[]): UserMessage[] =>
  posts.filter((m) => m.t === "message/set").map((m) => m.message as UserMessage);

describe("VS Code intent boundary (3B)", () => {
  it("an intent whose handler throws becomes internal.unexpected in chat scope, with a numbered client-log line", async () => {
    const h = loadHostPanel(undefined, undefined, {
      editMessage: async () => { throw new Error("editor exploded"); },
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/edit-message", chatId, text: "x" });
      const messages = setFrames(h.posts);
      assert.equal(messages.length, 1);
      const message = messages[0]!;
      assert.equal(message.code, "internal.unexpected");
      assert.equal(message.text, "Something went wrong.");
      assert.deepEqual(message.scope, { kind: "chat", chatId });
      assert.equal(message.owner, "host");
      assert.equal(message.diagnosticRef, 1);
      assert.equal(message.detail, undefined, "the error text is never shown");
      const expectedLine = panelLogLine.error(1, "chat/edit-message", "unexpected", "editor exploded");
      const line = h.log.find((l) => l === expectedLine);
      assert.ok(line, "the client log carries the ref");
      assert.equal(line, expectedLine);
      assert.deepEqual(
        h.logEntries.filter((entry) => entry.line === expectedLine),
        [{ level: "error", line }],
        "the numbered error line is raised at error level",
      );
    } finally {
      h.dispose();
    }
  });

  it("an intent that names no chat is raised in app scope, and refs are monotonic", async () => {
    const h = loadHostPanel(undefined, undefined, {
      consent: { has: () => { throw new Error("consent store exploded"); }, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() },
    });
    try {
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const messages = setFrames(h.posts);
      assert.deepEqual(messages.map((m) => m.scope), [{ kind: "app" }, { kind: "app" }]);
      assert.deepEqual(messages.map((m) => m.diagnosticRef), [1, 2]);
      assert.equal(messages[1]!.count, 2, "the repeat merges into one message");
      assert.ok(h.log.some((l) => l.startsWith(panelLogLine.errorRef(1, "welcome/click"))));
      assert.ok(h.log.some((l) => l.startsWith(panelLogLine.errorRef(2, "welcome/click"))));
    } finally {
      h.dispose();
    }
  });

  it("a handler that returns nothing is unchanged: no message, no error line", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/draft", chatId, text: "hello" });
      assert.deepEqual(setFrames(h.posts), []);
      assert.equal(h.log.some((l) => l.startsWith(PANEL_LOG_PREFIX.error)), false);
    } finally {
      h.dispose();
    }
  });

  it("a rejected intent (failed validation) is logged as before and raises nothing", async () => {
    const h = loadHostPanel();
    try {
      await h.receive({ command: "chat/draft", chatId: "no-such-chat", text: "x" });
      assert.deepEqual(setFrames(h.posts), []);
      assert.ok(h.log.some((l) => l.startsWith(PANEL_LOG_PREFIX.rejectedIntent)));
      assert.ok(
        h.logEntries.some((entry) => entry.level === "warn" && entry.line.startsWith(PANEL_LOG_PREFIX.rejectedIntent)),
        "rejected intents are logged at warn level",
      );
    } finally {
      h.dispose();
    }
  });
});

describe("VS Code native notifications on the panel center (3B)", () => {
  type Seen = { message: UserMessage; panelVisible: boolean; showing: Record<string, boolean> };
  function recordingPort(watch: string[]): { port: NativeMessagePort; seen: Seen[] } {
    const seen: Seen[] = [];
    return {
      seen,
      port: {
        show(message, ctx: NativeMessageContext) {
          seen.push({ message, panelVisible: ctx.panelVisible, showing: Object.fromEntries(watch.map((id) => [id, ctx.chatShowing(id)])) });
          return false;
        },
        notifyOutsidePanel: () => undefined,
      },
    };
  }

  it("a raised message goes to the port with the panel's visibility and which chat is showing", async () => {
    const watch: string[] = ["other"];
    const r = recordingPort(watch);
    const h = loadHostPanel(undefined, undefined, { nativeMessages: r.port });
    try {
      const chatId = await startChat(h);
      watch.push(chatId);
      h.panel.messages.raise("agent.auth-required", { kind: "chat", chatId }, { agent: "Claude Code" } as never, { needsAction: true });
      assert.equal(r.seen.length, 1);
      assert.equal(r.seen[0]!.message.scope.kind, "chat");
      assert.equal(r.seen[0]!.panelVisible, true);
      assert.deepEqual(r.seen[0]!.showing, { other: false, [chatId]: true }, "the displayed chat shows, another does not");

      h.setViewVisible(false);
      h.panel.messages.raise("agent.auth-required", { kind: "chat", chatId }, { agent: "Claude Code" } as never, { needsAction: true, key: "second" });
      assert.equal(r.seen[1]!.panelVisible, false, "a hidden panel is reported hidden");
      assert.deepEqual(r.seen[1]!.showing, { other: false, [chatId]: false }, "nothing shows in a hidden panel");
    } finally {
      h.dispose();
    }
  });

  it("with no attached surface a global needsAction message is not shown in the panel and goes native", async () => {
    const shown: string[] = [];
    const port = createNativeMessagePort({
      window: {
        showInformationMessage: async (text: string) => { shown.push(text); return undefined; },
        showWarningMessage: async (text: string) => { shown.push(text); return undefined; },
        showErrorMessage: async (text: string) => { shown.push(text); return undefined; },
      } as never,
      openChat: () => {},
    });
    const h = loadHostPanel(undefined, undefined, { nativeMessages: port });
    try {
      await startChat(h);
      h.panel.messages.raise("agent.auth-required", { kind: "app" }, { agent: "Claude Code" } as never, { needsAction: true });
      assert.equal(shown.length, 0, "a visible surface shows the message in the panel");
      h.disposeView();
      h.panel.messages.raise("agent.auth-required", { kind: "app" }, { agent: "Claude Code" } as never, { needsAction: true, key: "global-after-close" });
      assert.equal(shown.length, 1, "no attached surface means nothing shows it, so the native toast fires");
    } finally {
      h.dispose();
    }
  });

  it("a clear does not reach the port; the bar still gets every frame", async () => {
    const r = recordingPort([]);
    const h = loadHostPanel(undefined, undefined, { nativeMessages: r.port });
    try {
      h.panel.messages.raise("connection.reconnecting", { kind: "app" });
      h.panel.messages.clear("connection.reconnecting:app");
      assert.equal(r.seen.length, 1);
      assert.ok(h.posts.some((m) => m.t === "message/clear"));
    } finally {
      h.dispose();
    }
  });
});

describe("Details on the VS Code host (3B)", () => {
  it("message/action details reveals the client log; a message without a diagnosticRef offers none", async () => {
    let shown = 0;
    const h = loadHostPanel(undefined, undefined, { showLog: () => { shown += 1; } });
    try {
      h.panel.messages.raise("connection.reconnecting", { kind: "app" }, undefined, { diagnosticRef: 4 });
      await h.receive({ command: "message/action", key: "connection.reconnecting:app", actionId: "details" });
      assert.equal(shown, 1);

      h.panel.messages.raise("connection.disconnected", { kind: "app" });
      await h.receive({ command: "message/action", key: "connection.disconnected:app", actionId: "details" });
      assert.equal(shown, 1, "no diagnosticRef, no Details");
      assert.ok(h.log.some((l) => l === messageActionMissingLog("panel")));
    } finally {
      h.dispose();
    }
  });
});

describe("VS Code Sending… status (4C)", () => {
  it("keeps Sending… through an agent stderr row during session/new and clears it on the first agent row", async () => {
    let stderr: (line: string) => void = () => {};
    const h = loadHostPanel(() => ({
      newSession: () => {
        stderr("agent is starting");
        return { sessionId: "s1" } as never;
      },
    }));
    try {
      const chatId = await startChat(h);
      stderr = (line) => h.toolsFor(chatId).stderr(line);
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      await waitUntil(() => h.posts.some((p) => p.t === "message/clear") ? true : undefined);
      await waitUntil(() => rowTypes(h.posts).includes("agent") ? true : undefined);
      const sending = h.posts.find((p) => p.t === "message/set"
        && (p.message as UserMessage).code === "delivery.sending") as { message: UserMessage } | undefined;
      assert.ok(sending, "Sending… was raised");
      const key = sending.message.key;
      const clearAt = h.posts.findIndex((p) => p.t === "message/clear" && p.key === key);
      const rowAt = (type: string): number => h.posts.findIndex((p) => rowType(p) === type);
      assert.ok(rowAt("stderr") >= 0, "the stderr row reached the webview");
      assert.ok(rowAt("stderr") < clearAt, "Sending… survived the stderr row");
      assert.ok(clearAt >= 0 && clearAt < rowAt("agent"), "Sending… cleared on the first agent row");
    } finally {
      h.dispose();
    }
  });
});

function rowType(post: Record<string, unknown>): string | undefined {
  const op = post.op as { kind?: string; item?: { type?: string } } | undefined;
  return post.t === "op" && op?.kind === "append" ? op.item?.type : undefined;
}
const rowTypes = (posts: Record<string, unknown>[]): (string | undefined)[] => posts.map(rowType);
