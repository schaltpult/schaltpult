// 8G2 characterisation for the intent handlers the existing suites never
// reach (instrumented P+E run: ninth such arm is listed in the report as an
// unreachable pre-existing path). Each case drives the REAL compiled panel
// through `onDidReceiveMessage`, asserts the host-observable behaviour, and
// fails closed for a forged second attempt.
import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type { AuthController } from "../src/connection/authController.js";
import { DEFAULT_INACTIVITY_WARNING_SECONDS } from "../src/host/turnWatchdog.js";
import type { ToolItem } from "../src/timeline/types.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { manualPorts } from "./support/manualTimer.js";
import {
  flushTwice,
  loadHostPanel,
  startChat,
  waitFor,
  type HostHarness,
} from "./support/panelHostHarness.js";

type Post = Record<string, unknown> & { t?: string };
const lastOf = (h: HostHarness, t: string): Post | undefined =>
  [...h.posts].reverse().find((p) => p.t === t) as Post | undefined;

describe("panel intent dispatch characterisation (8G2)", () => {
  it("welcome/add-agent opens the add form; agent-form/back returns to welcome", async () => {
    const h = loadHostPanel();
    try {
      await h.receive({ command: "welcome/add-agent" });
      assert.equal(lastOf(h, "view")!.view, "add-form");

      await h.receive({ command: "agent-form/back" });
      const back = lastOf(h, "view")!;
      assert.equal(back.view, "welcome");
      assert.deepEqual(back.catalog, [{ name: "demo-agent", displayName: "demo-agent" }]);
    } finally {
      h.dispose();
    }
  });

  it("chat/auth-pick and chat/auth-cancel reach the owning auth controller", async () => {
    const calls: string[] = [];
    const auth: AuthController = {
      notifyRpcError: () => undefined, offer: () => undefined, withdrawOffer: () => undefined,
      selectMethod: (chatId, methodId) => calls.push(`pick:${chatId}:${methodId}`),
      cancel: (chatId) => calls.push(`cancel:${chatId}`),
      retire: () => undefined,
      state: () => "waiting-pick",
      describe: () => ({ state: "waiting-pick", methodIds: ["agent-login"] }),
    };
    const h = loadHostPanel(undefined, undefined, { auth });
    const chatId = await startChat(h);
    try {
      await h.receive({ command: "chat/auth-pick", chatId, methodId: "agent-login" });
      await h.receive({ command: "chat/auth-cancel", chatId });
      assert.deepEqual(calls, [`pick:${chatId}:agent-login`, `cancel:${chatId}`]);
    } finally {
      await h.registry.close(chatId);
      h.dispose();
    }
  });

  it("chat/dismiss-health records the dismissal and re-posts the owned health fact", async () => {
    const ports = manualPorts();
    const h = loadHostPanel(
      () => ({ prompt: () => new Promise(() => {}) }),
      undefined,
      { watchdogPorts: ports },
    );
    const chatId = await startChat(h);
    try {
      await h.receive({ command: "chat/send", chatId, text: "work" });
      await flushTwice();
      ports.advance(DEFAULT_INACTIVITY_WARNING_SECONDS * 1000);
      const entry = h.registry.get(chatId)!;
      assert.equal(entry.chat.turnHealth().state, "possibly-stalled");

      await h.receive({ command: "chat/dismiss-health", chatId });
      assert.equal(entry.chat.healthDismissed(), true);
      const health = lastOf(h, "turn-health")!;
      assert.equal(health.chatId, chatId);
      assert.notEqual(health.health, null, "the stall fact survives its dismissal");
      assert.equal(health.dismissed, true);
    } finally {
      await h.registry.close(chatId);
      h.dispose();
    }
  });

  it("chat/cancel-load aborts the in-flight open and lifts the overlay", async () => {
    let aborted = false;
    const h = loadHostPanel(() => ({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { loadSession: true },
      },
      loadSession: (_params, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new RequestError(-32800, "cancelled"));
          });
        }),
    }));
    let opening: Promise<unknown> | undefined;
    try {
      opening = h.panel.openExistingSession({
        agentName: "demo-agent",
        cwd: "/w",
        sessionId: "session-1",
        label: "History",
        via: "load",
      });
      const up = (await waitFor(() =>
        h.posts.find((p) => p.t === "load/overlay" && p.up === true),
      )) as Post;
      const chatId = up.chatId as string;
      // The overlay precedes the spawn/initialize handshake; the load's
      // abortable operation exists only once the RPC is in flight.
      await waitFor(() => {
        try {
          return h.toolsFor(chatId).mock.received.load.length > 0 ? true : undefined;
        } catch {
          return undefined;
        }
      }, 3000);

      await h.receive({ command: "chat/cancel-load", chatId });
      assert.equal(aborted, true, "the load operation's abort signal fired");
      await opening;
      const down = lastOf(h, "load/overlay")!;
      assert.equal(down.chatId, chatId);
      assert.equal(down.up, false);
    } finally {
      await opening?.catch(() => undefined);
      await flushTwice();
      for (const entry of h.registry.all()) await h.registry.close(entry.chatId);
      h.dispose();
    }
  });

  it("tool/cancel-item re-reads the advertised gate and cancels exactly once", async () => {
    const rowId = "tool-row-1";
    const toolItem: ToolItem = {
      type: "tool",
      id: rowId,
      toolCallId: "tc-1",
      title: "Run",
      kind: "execute",
      status: "running",
      content: "",
      html: "",
      canCancel: true,
    };
    let targetId = "";
    let fakeChat: import("../src/chat/chatTypes.js").ChatAggregate | undefined;
    const h = loadHostPanel(undefined, (real) => ({
      ...real,
      get(chatId) {
        const entry = real.get(chatId);
        if (entry === undefined || chatId !== targetId || fakeChat === undefined) return entry;
        return { ...entry, chat: fakeChat };
      },
    }));
    const cancelled: string[] = [];
    try {
      const chatId = await startChat(h);
      const entry = h.registry.get(chatId)!;
      fakeChat = {
        ...entry.chat,
        snapshot: () => ({ rev: 1, items: [toolItem] }),
        cancelItem: async (id) => {
          cancelled.push(id);
          return { ok: true };
        },
      };
      targetId = chatId;

      await h.receive({ command: "tool/cancel-item", chatId, toolRowId: rowId });
      assert.deepEqual(cancelled, [rowId]);

      // The gate is re-read: an id the snapshot does not offer is refused.
      await h.receive({ command: "tool/cancel-item", chatId, toolRowId: "not-a-row" });
      assert.deepEqual(cancelled, [rowId]);
    } finally {
      targetId = "";
      fakeChat = undefined;
      for (const chat of h.registry.all()) await h.registry.close(chat.chatId);
      h.dispose();
    }
  });

  it("recovery/new-session-cancel disarms the confirmation; a later confirm creates nothing", async () => {
    const h = loadHostPanel(() => ({
      newSession: () => {
        throw new Error("session creation exploded");
      },
    }));
    const chatId = await startChat(h);
    try {
      await h.receive({ command: "chat/send", chatId, text: "turn one" });
      await waitFor(() =>
        h.registry.get(chatId)!.chat.state().binding.state === "failed-open" ? true : undefined,
      );
      await h.receive({ command: "recovery/new-session", chatId });
      const armed = lastOf(h, "recovery")!;
      assert.equal(armed.confirmNewSession, true);

      await h.receive({ command: "recovery/new-session-cancel", chatId });
      const cancelled = lastOf(h, "recovery")!;
      assert.equal(cancelled.kind, armed.kind);
      assert.equal(cancelled.confirmNewSession, undefined, "the armed confirmation is cleared");

      const openBefore = h.registry.all().length;
      await h.receive({ command: "recovery/new-session-confirm", chatId });
      assert.equal(h.registry.all().length, openBefore, "the consumed confirmation cannot start a chat");
    } finally {
      for (const entry of h.registry.all()) await h.registry.close(entry.chatId);
      h.dispose();
    }
  });
});
