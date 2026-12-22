// P-1 characterisation: the PanelHostState the native panel builds for a fixed
// set of fixtures, frozen as JSON. The refactor that moves the projection into
// one shared function must leave every fixture byte-identical.
//
// Regenerate only on purpose: ACP_UPDATE_HOST_STATE_GOLDEN=1.

import assert from "node:assert/strict";
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk/unstable";
import type { AuthController } from "../src/connection/authController.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import {
  checkHostStateGolden,
  frozenJson,
  goldenFixtureNames,
  PROBE_COMMAND,
  probePanelHostState,
} from "./support/hostStateProbe.js";
import {
  flushTwice,
  loadHostPanel,
  startChat,
  startChatted,
  waitFor,
  type HostHarness,
} from "./support/panelHostHarness.js";

const seen: string[] = [];

/** The state the panel builds right now: one refused probe command, recorded at the validator. */
async function freeze(name: string, h: HostHarness, ids: Record<string, string> = {}): Promise<void> {
  const probe = probePanelHostState();
  try {
    await h.receive(PROBE_COMMAND);
  } finally {
    probe.restore();
  }
  const state = probe.states.at(-1);
  assert.ok(state, "the panel validated the probe command against a host state");
  seen.push(name);
  await checkHostStateGolden("panel", name, frozenJson(state, ids));
}

const permission = (sessionId: string, toolCallId: string): RequestPermissionRequest => ({
  sessionId,
  toolCall: { toolCallId, title: `Run ${toolCallId}` },
  options: [
    { optionId: "allow", name: "Allow", kind: "allow_once" as const },
    { optionId: "deny", name: "Deny", kind: "reject_once" as const },
  ],
});

const LOAD_CAPS = { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } };

function deferredLoad(): { release(): void; loadSession(): Promise<never> } {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  return { release, loadSession: () => gate.then(() => ({}) as never) };
}

/** A root with one running child announced and (optionally) one retained message. */
async function chatWithChild(h: HostHarness): Promise<{ chatId: string; childId: string; tools: ReturnType<HostHarness["toolsFor"]> }> {
  const chatId = await startChat(h);
  const tools = h.toolsFor(chatId);
  await h.receive({ command: "chat/send", chatId, text: "root turn" });
  await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
  tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" }, capabilities: { cancel: {} } });
  const childId = await waitFor(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
  return { chatId, childId, tools };
}

async function showChild(h: HostHarness, chatId: string, childId: string): Promise<void> {
  assert.notEqual(h.panel.overview.activateChild(chatId, childId), false);
  await flushTwice();
}

describe("P-1 panel hostState characterisation", function () {
  this.timeout(30_000);

  after(async () => {
    const recorded = await goldenFixtureNames("panel");
    assert.deepEqual([...recorded].sort(), [...seen].sort(), "every golden fixture is exercised and none is stale");
  });

  it("welcome, no chat", async () => {
    const h = loadHostPanel();
    try {
      await freeze("welcome", h);
    } finally {
      h.dispose();
    }
  });

  it("show-chat live: a started chat with a root card and a stored tool item", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChatted(h);
      const tools = h.toolsFor(chatId);
      await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
      tools.deliver({
        sessionId: "s1",
        update: { sessionUpdate: "tool_call", toolCallId: "call_root_1", title: "edit", kind: "edit", locations: [{ path: "/ws/a.txt", line: 3 }] },
      });
      void tools.mock.requestPermission(permission("s1", "root-call"));
      await waitFor(() => h.registry.get(chatId)!.chat.pendingInteractions()[0]);
      await flushTwice();
      await freeze("show-chat-live", h, { [chatId]: "<chat>" });
    } finally {
      h.dispose();
    }
  });

  it("show-chat crashed: the owning chat's agent exited", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChatted(h);
      h.toolsFor(chatId).crash({ code: 1, signal: null, stderr: "characterisation crash" });
      await waitFor(() => {
        const phase = h.registry.get(chatId)!.chat.state().lifecycle.phase;
        return phase === "crashed" || phase === "error" ? phase : undefined;
      });
      await flushTwice();
      await freeze("show-chat-crashed", h, { [chatId]: "<chat>" });
    } finally {
      h.dispose();
    }
  });

  it("show-chat with a sign-in flow pinned to the chat", async () => {
    const flows = new Set<string>();
    const auth: AuthController = {
      notifyRpcError: () => undefined, offer: () => undefined, withdrawOffer: () => undefined,
      selectMethod: () => undefined,
      cancel: () => undefined,
      retire: () => undefined,
      state: () => undefined,
      describe: (id) => (flows.has(id) ? { state: "waiting-pick", methodIds: ["agent-login", "terminal"] } : undefined),
    };
    const h = loadHostPanel(undefined, undefined, { auth });
    try {
      const chatId = await startChat(h);
      flows.add(chatId);
      await freeze("show-chat-auth-flow", h, { [chatId]: "<chat>" });
    } finally {
      h.dispose();
    }
  });

  it("show-chat while a reconnect restore is in flight (recovery gate, load overlay)", async () => {
    const restore = deferredLoad();
    const h = loadHostPanel(() => ({ initialize: LOAD_CAPS, loadSession: restore.loadSession }));
    try {
      const { chatId, tools } = await chatWithChild(h);
      tools.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await new Promise((r) => setTimeout(r, 40));
      const reconnecting = h.registry.get(chatId)!.chat.reconnect();
      await waitFor(() => (h.registry.get(chatId)!.chat.state().binding.state === "restoration-required" ? true : undefined));
      await flushTwice();
      await freeze("show-chat-restoring", h, { [chatId]: "<chat>" });
      restore.release();
      await reconnecting;
    } finally {
      h.dispose();
    }
  });

  it("consent view over a pending chat", async () => {
    const entry = { name: "gated", agentDefinition: { command: "gated-cmd", displayName: "Gated" } } as CatalogEntry;
    const h = loadHostPanel(undefined, undefined, {
      catalog: [entry],
      consent: { has: () => false, grant: () => undefined, flush: async () => undefined },
    });
    try {
      await h.receive({ command: "welcome/click", name: "gated" });
      const consent = h.posts.find((p) => p.t === "view" && p.view === "consent");
      assert.ok(consent, "the consent view is displayed");
      const pending = typeof consent.chatId === "string" ? consent.chatId : "";
      await freeze("consent", h, pending === "" ? {} : { [pending]: "<pending>" });
    } finally {
      for (const entry of h.registry.all()) entry.chat.dispose();
      h.dispose();
    }
  });

  it("launcher open on the welcome view (no conversation)", async () => {
    const h = loadHostPanel();
    try {
      h.panel.overviewActions.start();
      await flushTwice();
      await freeze("launcher-welcome", h);
    } finally {
      h.dispose();
    }
  });

  it("launcher open over a focused chat", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChatted(h);
      h.panel.overviewActions.start();
      await flushTwice();
      await freeze("launcher-over-chat", h, { [chatId]: "<chat>" });
    } finally {
      h.dispose();
    }
  });

  it("show-child on a live child with a pending child card and a child tool item", async () => {
    const h = loadHostPanel();
    try {
      const { chatId, childId, tools } = await chatWithChild(h);
      tools.deliver({
        sessionId: "child-1",
        update: { sessionUpdate: "tool_call", toolCallId: "call_kid_1", title: "edit", kind: "edit", locations: [{ path: "/ws/b.txt", line: 7 }] },
      });
      await showChild(h, chatId, childId);
      void tools.mock.requestPermission(permission("child-1", "kid-call"));
      await waitFor(() => h.registry.get(chatId)!.chat.pendingInteractions()[0]);
      await flushTwice();
      await freeze("show-child-live", h, { [chatId]: "<chat>", [childId]: "<child>" });
    } finally {
      h.dispose();
    }
  });

  it("show-child on a retained historical child (restored root, not request-only)", async () => {
    const restore = deferredLoad();
    const h = loadHostPanel(() => ({ initialize: LOAD_CAPS, loadSession: restore.loadSession }));
    try {
      const { chatId, childId, tools } = await chatWithChild(h);
      tools.mock.sendChildUpdate("child-1", {
        sessionUpdate: "agent_message_chunk",
        messageId: "cm-1",
        content: { type: "text", text: "retained child work" },
      });
      await waitFor(() =>
        (h.registry.get(chatId)!.chat.childNodes().find((n) => n.childId === childId)!.snapshot().items.length > 0 ? true : undefined),
      );
      tools.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await new Promise((r) => setTimeout(r, 40));
      const reconnecting = h.registry.get(chatId)!.chat.reconnect();
      await waitFor(() => (h.registry.get(chatId)!.chat.state().binding.state === "restoration-required" ? true : undefined));
      restore.release();
      await reconnecting;
      await waitFor(() => (h.registry.get(chatId)!.chat.state().binding.state === "established" ? true : undefined));
      await showChild(h, chatId, childId);
      const node = h.registry.get(chatId)!.chat.childNodes().find((n) => n.childId === childId)!;
      assert.equal(node.snapshot().historical, true, "the retained child is historical");
      assert.equal(node.requestOnly(), undefined, "and not request-only");
      await freeze("show-child-historical", h, { [chatId]: "<chat>", [childId]: "<child>" });
    } finally {
      h.dispose();
    }
  });
});
