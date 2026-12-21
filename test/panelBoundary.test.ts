// Messages refactor 3B, VS Code host: the intent boundary in handleIntent, the
// native-notification wiring on the panel's MessageCenter, and the Details action.
// The host is the real compiled panel on panelHostHarness.
import assert from "node:assert/strict";
import type { UserMessage } from "../src/messages/model.js";
import type { NativeMessageContext, NativeMessagePort } from "../src/vscode/nativeMessages.js";
import { loadHostPanel, startChat, waitFor } from "./support/panelHostHarness.js";

const setFrames = (posts: Record<string, unknown>[]): UserMessage[] =>
  posts.filter((m) => m.t === "message/set").map((m) => m.message as UserMessage);

describe("VS Code intent boundary (3B)", () => {
  it("an intent whose handler throws becomes internal.unexpected in chat scope, with a numbered client-log line", async () => {
    const h = loadHostPanel(undefined, undefined, {
      pickAttachments: async () => { throw new Error("picker exploded"); },
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/attach", chatId });
      const messages = setFrames(h.posts);
      assert.equal(messages.length, 1);
      const message = messages[0]!;
      assert.equal(message.code, "internal.unexpected");
      assert.equal(message.text, "Something went wrong.");
      assert.deepEqual(message.scope, { kind: "chat", chatId });
      assert.equal(message.owner, "host");
      assert.equal(message.diagnosticRef, 1);
      assert.equal(message.detail, undefined, "the error text is never shown");
      const line = h.log.find((l) => l.includes("error #1"));
      assert.ok(line, "the client log carries the ref");
      assert.match(line, /^panel: error #1 \(chat\/attach\) unexpected: picker exploded$/);
      assert.deepEqual(
        h.logEntries.filter((entry) => entry.line.includes("error #1")),
        [{ level: "error", line }],
        "the numbered error line is raised at error level",
      );
    } finally {
      h.dispose();
    }
  });

  it("an intent that names no chat is raised in app scope, and refs are monotonic", async () => {
    const h = loadHostPanel(undefined, undefined, {
      consent: { has: () => { throw new Error("consent store exploded"); }, grant: () => {}, flush: () => Promise.resolve() },
    });
    try {
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      const messages = setFrames(h.posts);
      assert.deepEqual(messages.map((m) => m.scope), [{ kind: "app" }, { kind: "app" }]);
      assert.deepEqual(messages.map((m) => m.diagnosticRef), [1, 2]);
      assert.equal(messages[1]!.count, 2, "the repeat merges into one message");
      assert.ok(h.log.some((l) => l.includes("error #1 (welcome/click)")));
      assert.ok(h.log.some((l) => l.includes("error #2 (welcome/click)")));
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
      assert.equal(h.log.some((l) => l.includes("error #")), false);
    } finally {
      h.dispose();
    }
  });

  it("a rejected intent (failed validation) is logged as before and raises nothing", async () => {
    const h = loadHostPanel();
    try {
      await h.receive({ command: "chat/draft", chatId: "no-such-chat", text: "x" });
      assert.deepEqual(setFrames(h.posts), []);
      assert.ok(h.log.some((l) => l.startsWith("panel: rejected webview intent")));
      assert.ok(
        h.logEntries.some((entry) => entry.level === "warn" && entry.line.startsWith("panel: rejected webview intent")),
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
      assert.ok(h.log.some((l) => l.includes("message/action without a live message or handler")));
    } finally {
      h.dispose();
    }
  });

  it("the ref a failing intent carries is the number in the log line Details reveals", async () => {
    let shown = 0;
    const h = loadHostPanel(undefined, undefined, {
      showLog: () => { shown += 1; },
      openInactivitySettings: () => { throw new Error("no settings"); },
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/open-inactivity-settings", chatId });
      const message = setFrames(h.posts)[0]!;
      await h.receive({ command: "message/action", key: message.key, actionId: "details" });
      assert.equal(shown, 1);
      assert.ok(h.log.some((l) => l.includes(`error #${message.diagnosticRef} `)), "the log line carries the same number");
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
      await waitFor(() => (h.posts.some((p) => p.t === "message/clear") ? true : undefined));
      await waitFor(() => (rowTypes(h.posts).includes("agent") ? true : undefined));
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
