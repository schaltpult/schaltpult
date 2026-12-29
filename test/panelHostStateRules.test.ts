// P-1: the rules both hosts now share, driven through the real panel (real
// registry, real aggregates, mock agents). The projection itself is covered in
// panelHostState.test.ts; these tests pin what the native panel does with it.

import assert from "node:assert/strict";
import type { AuthController } from "../src/connection/authController.js";
import { PROBE_COMMAND, probePanelHostState } from "./support/hostStateProbe.js";
import { flushTwice, loadHostPanel, startChat, startChatted, type HostHarness, waitUntil, waitForValue } from "./support/panelHostHarness.js";

/** The state the panel builds right now (one refused probe command, recorded at the validator). */
async function stateNow(h: HostHarness) {
  const probe = probePanelHostState();
  try {
    await h.receive(PROBE_COMMAND);
  } finally {
    probe.restore();
  }
  const state = probe.states.at(-1);
  assert.ok(state, "the panel validated the probe command against a host state");
  return state;
}

async function crashChat(h: HostHarness, chatId: string): Promise<void> {
  h.toolsFor(chatId).crash({ code: 1, signal: null, stderr: "rules crash" });
  await waitForValue(() => {
    const phase = h.registry.get(chatId)!.chat.state().lifecycle.phase;
    return phase === "crashed" || phase === "error" ? phase : undefined;
  });
  await flushTwice();
}

/** A root with one running child announced. */
async function chatWithChild(h: HostHarness): Promise<{ chatId: string; childId: string; tools: ReturnType<HostHarness["toolsFor"]> }> {
  const chatId = await startChat(h);
  const tools = h.toolsFor(chatId);
  await h.receive({ command: "chat/send", chatId, text: "root turn" });
  await waitUntil(() => tools.mock.received.prompt.length === 1 ? true : undefined);
  tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" }, capabilities: { cancel: {} } });
  const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.find(id => !id.startsWith("ig:")));
  return { chatId, childId, tools };
}

describe("P-1 panel host-state rules", function () {
  this.timeout(30_000);

  describe("live follows the view, not the phase", () => {
    it("chat/stop from the chat view of a crashed chat is accepted and takes the close path (closeChat)", async () => {
      const h = loadHostPanel();
      try {
        const chatId = await startChatted(h);
        await crashChat(h, chatId);
        const state = await stateNow(h);
        assert.equal(state.crashed, true);
        assert.equal(state.live, true, "live is the view alone");
        const before = h.posts.length;

        await h.receive({ command: "chat/stop", chatId });
        await waitUntil(() => h.registry.get(chatId) === undefined ? true : undefined);
        await flushTwice();

        assert.ok(
          h.posts.slice(before).some(post => post.t === "view" && post.view === "welcome"),
          "closeChat ran: the crashed chat is gone and the welcome view follows",
        );
      } finally {
        h.dispose();
      }
    });

    it("chat/cancel-turn and chat/dismiss-health for a crashed chat are admitted and change nothing", async () => {
      const h = loadHostPanel();
      try {
        const chatId = await startChatted(h);
        await crashChat(h, chatId);
        const before = h.posts.length;

        await h.receive({ command: "chat/cancel-turn", chatId, generation: 1, turnToken: 1 });
        assert.equal(h.posts.length, before, "cancel-turn acts on nothing and posts nothing");
        await h.receive({ command: "chat/dismiss-health", chatId, generation: 1, turnToken: 1 });
        await flushTwice();

        assert.notEqual(h.registry.get(chatId), undefined, "the chat stays open");
        const extra = h.posts.slice(before);
        assert.ok(extra.every(post => post.t === "turn-health"), `only the turn-health reply follows: ${JSON.stringify(extra)}`);
      } finally {
        h.dispose();
      }
    });
  });

  describe("the sign-in flow is described in show-chat only", () => {
    it("auth intents are refused from the child view and accepted in the chat view", async () => {
      const flows = new Set<string>();
      const cancelled: string[] = [];
      const auth: AuthController = {
        notifyRpcError: () => undefined, offer: () => undefined, withdrawOffer: () => undefined,
        selectMethod: () => undefined,
        cancel: id => { cancelled.push(id); },
        retire: () => undefined,
        state: () => undefined,
        describe: id => (flows.has(id) ? { state: "waiting-pick", methodIds: ["agent-login"] } : undefined),
      };
      const h = loadHostPanel(undefined, undefined, { auth });
      try {
        const { chatId, childId } = await chatWithChild(h);
        flows.add(chatId);

        assert.notEqual(h.panel.overview.activateChild(chatId, childId), false);
        await flushTwice();
        const inChild = await stateNow(h);
        assert.equal(inChild.view, "show-child");
        assert.equal(inChild.authFlow, undefined, "no flow is described outside show-chat");
        await h.receive({ command: "chat/auth-cancel", chatId });
        assert.deepEqual(cancelled, [], "the validator refused the auth intent from the child view");

        h.panel.activateChat(chatId, "overview");
        await flushTwice();
        assert.equal((await stateNow(h)).view, "show-chat");
        await h.receive({ command: "chat/auth-cancel", chatId });
        assert.deepEqual(cancelled, [chatId], "the same intent is accepted while the chat is shown");
      } finally {
        h.dispose();
      }
    });
  });

  describe("announced child ids: rows only", () => {
    it("the membership gate holds the child row and never an ig: group id", async () => {
      const h = loadHostPanel();
      try {
        const { chatId, childId, tools } = await chatWithChild(h);
        tools.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
        await waitForValue(() => {
          const node = h.registry.get(chatId)!.chat.childNodes().find(n => n.childId === childId);
          return node?.lastWorkState()?.kind === "idle" ? true : undefined;
        }, "the idle child state applied");
        await flushTwice();
        const state = await stateNow(h);
        const ids = state.childIdsByChat?.[chatId] ?? [];
        assert.ok(ids.includes(childId), "the announced row is a member");
        assert.deepEqual(ids.filter(id => id.startsWith("ig:")), [], "no synthesized idle-group id");
      } finally {
        h.dispose();
      }
    });
  });

  it("the palette offers a subagent for switching, never for stopping", async () => {
    const h = loadHostPanel();
    try {
      const { chatId, childId } = await chatWithChild(h);
      const offered = async (command: () => unknown) => {
        await command();
        return (h.quickPicks.at(-1) as { chatId: string; childId?: string }[]).map(item => item.childId ?? item.chatId);
      };
      assert.deepEqual(await offered(() => h.panel.commands.switchChat()), [chatId, childId]);
      assert.deepEqual(await offered(() => h.panel.commands.stopChat()), [chatId]);
    } finally {
      h.dispose();
    }
  });
});
