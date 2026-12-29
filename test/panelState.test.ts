// A09 (06.2-22): explicit host presentation state. The visible flow is a
// discriminated fact separate from registry focus; per-chat presentation
// records are grouped; covered consent/replacement workflows restore the
// focused chat with zero RPC, and a stale epoch can never select a new flow.

import assert from "node:assert/strict";
import {
  applyFlowTransition,
  createChatDisplayStore,
  initialPanelFlow,
  revealTargetOf,
  visibleViewOf,
} from "../src/wire/panelState.js";
import { createChatOpRouter } from "../src/chat/chatRegistry.js";
import { loadHostPanel, startChatted, flushTwice, activateChat, requestClose } from "./support/panelHostHarness.js";
import type { FlowTransition, TransitionOutcome, VisibleFlow } from "../src/wire/panelState.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";

/** Narrows an applied outcome to its state. */
const appliedState = (out: TransitionOutcome) => {
  assert.equal(out.status, "applied");
  return out.state;
};

const MULTI = "covered draft ✓ 𝄞";

describe("A09 panelState", () => {
  describe("pure visible-flow transitions", () => {
    it("cover-consent records the covered chat and dismiss-cover restores its show-chat view", () => {
      let s = appliedState(applyFlowTransition(initialPanelFlow, { t: "show-chat", chatId: "a" }));
      const out = applyFlowTransition(s, {
        t: "cover-consent",
        pendingChatId: "pending-1",
        coveredChatId: "a",
      });
      assert.equal(out.status, "applied");
      s = appliedState(out);
      assert.deepEqual(visibleViewOf(s.flow), { view: "consent", chatId: "pending-1" });
      const dismissed = applyFlowTransition(s, { t: "dismiss-cover" });
      assert.equal(dismissed.status, "applied");
      assert.deepEqual(visibleViewOf(dismissed.state.flow), { view: "show-chat", chatId: "a" });
      assert.ok(dismissed.state.epoch > s.epoch, "restores bump the epoch");
    });

    it("an old epoch cannot select a new flow (stale continuations are ignored)", () => {
      let s = appliedState(applyFlowTransition(initialPanelFlow, { t: "show-chat", chatId: "a" }));
      const e0 = s.epoch;
      s = appliedState(applyFlowTransition(s, { t: "show-chat", chatId: "b" })); // newer flow won
      const stale = applyFlowTransition(s, { t: "show-chat", chatId: "c" }, { expectEpoch: e0 });
      assert.equal(stale.status, "ignored");
      assert.equal((stale as { reason?: string }).reason, "stale-epoch");
      assert.deepEqual(visibleViewOf(s.flow), { view: "show-chat", chatId: "b" }, "state untouched");
    });

    it("dismiss-cover outside a cover (or with no covered chat) has no effect", () => {
      const out = applyFlowTransition(initialPanelFlow, { t: "dismiss-cover" });
      assert.equal(out.status, "ignored");
      const coveredNone = appliedState(applyFlowTransition(initialPanelFlow, {
        t: "cover-consent",
        pendingChatId: "p",
        coveredChatId: "",
      }));
      assert.equal(applyFlowTransition(coveredNone, { t: "dismiss-cover" }).status, "ignored");
    });

  });

  describe("reveal target (34-04 RVS-01)", () => {
    const flowAfter = (transition: FlowTransition): VisibleFlow =>
      appliedState(applyFlowTransition(initialPanelFlow, transition)).flow;

    it("a displayed chat reveals with the root chatId only", () => {
      assert.deepEqual(revealTargetOf(flowAfter({ t: "show-chat", chatId: "a" }), true), { chatId: "a" });
    });

    it("a displayed child transcript carries the root chatId and the childId", () => {
      assert.deepEqual(
        revealTargetOf(flowAfter({ t: "show-child", chatId: "root-1", childId: "c1" }), true),
        { chatId: "root-1", childId: "c1" },
      );
    });

    it("every non-transcript flow has no reveal target", () => {
      const flows: VisibleFlow[] = [
        initialPanelFlow.flow,
        flowAfter({ t: "add-form" }),
        flowAfter({ t: "transitioning" }),
        flowAfter({ t: "cover-consent", pendingChatId: "p", coveredChatId: "a" }),
      ];
      for (const flow of flows) assert.equal(revealTargetOf(flow, true), null, flow.t);
    });

    it("no transition yields no target, even on a transcript", () => {
      assert.equal(revealTargetOf({ t: "show-chat", chatId: "a" }, false), null);
      assert.equal(revealTargetOf({ t: "show-child", chatId: "root-1", childId: "c1" }, false), null);
    });
  });

  describe("grouped chat display records", () => {

    it("unread keeps the FIRST unseen id and clearUnread returns it once", () => {
      const d = createChatDisplayStore();
      assert.equal(d.flagUnread("c", "i1"), true);
      assert.equal(d.flagUnread("c", "i2"), false, "already flagged — first id wins");
      assert.equal(d.hasUnread("c"), true);
      assert.deepEqual(d.clearUnread("c"), { cleared: true, firstItemId: "i1" });
      assert.equal(d.hasUnread("c"), false);
      assert.deepEqual(d.clearUnread("c"), { cleared: false, firstItemId: null }, "second clear has nothing");
      assert.deepEqual(d.clearUnread("unknown"), { cleared: false, firstItemId: null });
    });

    it("snapshot rev defaults to 0; loading label round-trips; retire drops everything", () => {
      const d = createChatDisplayStore();
      d.setLoading("c", true, "Loading…");
      assert.equal(d.isLoading("c"), true);
      assert.equal(d.loadLabelOf("c"), "Loading…");
      d.setLoading("c", false);
      assert.equal(d.isLoading("c"), false);
      d.setDraft("c", "keep");
      d.setTitle("c", "Named");
      d.retire("c");
      assert.equal(d.draftOf("c"), "");
      assert.equal(d.titleOf("c"), undefined);
    });
  });

  describe("R07 one op-router rev space (A09 task 2)", () => {
    it("revOf/snapshotted/forget: the router owns the single rev space", () => {
      const router = createChatOpRouter(() => "a");
      assert.equal(router.revOf("a"), 0);
      router.snapshotted("a", 7);
      assert.equal(router.revOf("a"), 7);
      assert.equal(router.deliver({ chatId: "a", rev: 7, op: { kind: "patch", id: "x", patch: {} } }), false, "rev == snapshotRev drops");
      assert.equal(router.deliver({ chatId: "a", rev: 8, op: { kind: "patch", id: "x", patch: {} } }), true);
      router.forget("a");
      assert.equal(router.revOf("a"), 0, "retirement clears the rev (no stale R6 bound)");
    });
  });

  describe("A09 host trace: consent covering a focused chat (compiled panel)", () => {
    it("consent covers the focused chat; decline restores snapshot+draft with zero RPC", async () => {
      let granted = true;
      const h = loadHostPanel(undefined, undefined, {
        consent: { has: () => granted, grant: () => { granted = true; }, revoke: () => {}, flush: () => Promise.resolve() },
      });
      try {
        const a = await startChatted(h);
        await h.receive({ command: "chat/draft", chatId: a, text: MULTI });
        granted = false; // revoke: the next start runs the consent overlay
        const current = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as { chatId?: string };
        await h.receive({ command: "welcome/click", name: "demo-agent", chatId: current!.chatId });
        const consentView = h.posts.filter((p) => p.t === "view" && p.view === "consent").at(-1);
        assert.ok(consentView, "consent view covers the panel");
        assert.equal(h.registry.focused()?.chatId, a, "registry focus stays authoritative on the covered chat");

        const rpcBefore = h.rpcCount();
        await h.receive({ command: "consent/decline", chatId: consentView!.chatId });
        const restored = h.posts.filter((p) => p.t === "view" && p.view === "show-chat" && p.chatId === a).at(-1) as { draft?: string | null };
        assert.ok(restored, "decline restored the covered chat's view");
        assert.equal(restored.draft, MULTI, "latest draft restored");
        assert.ok(h.posts.some((p) => p.t === "snapshot" && p.chatId === a), "snapshot replayed");
        assert.equal(h.rpcCount(), rpcBefore, "zero RPC — pure presentation restore");
      } finally {
        await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
      }
    });

    it("a refused consent/accept restores the covered chat view like decline", async () => {
      let granted = true;
      let failFlush = false;
      const h = loadHostPanel(undefined, undefined, {
        consent: {
          has: () => granted,
          grant: () => { granted = true; },
          revoke: () => { granted = false; },
          flush: async () => { if (failFlush) throw new Error("disk full"); },
        },
      });
      try {
        const a = await startChatted(h);
        await h.receive({ command: "chat/draft", chatId: a, text: MULTI });
        granted = false;
        failFlush = true;
        const current = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as { chatId?: string };
        await h.receive({ command: "welcome/click", name: "demo-agent", chatId: current!.chatId });
        const consentView = h.posts.filter((p) => p.t === "view" && p.view === "consent").at(-1);
        assert.ok(consentView, "consent view covers the chat");
        assert.equal(h.registry.focused()?.chatId, a);

        const accepted = h.posts.length;
        await h.receive({ command: "consent/accept", chatId: consentView!.chatId });
        await flushTwice();
        assert.ok(h.posts.slice(accepted).some((p) => p.t === "notice" && p.code === "consent.not-saved"), "refusal notice posted");
        const lastView = [...h.posts].reverse().find((p) => p.t === "view") as { view?: string; chatId?: string; draft?: string | null };
        assert.equal(lastView.view, "show-chat", "covered chat restored");
        assert.equal(lastView.chatId, a);
        assert.equal(lastView.draft, MULTI, "covered chat draft restored");
      } finally {
        await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
        h.dispose();
      }
    });

    it("a refused consent/accept after a definition change restores the covered chat too", async () => {
      let granted = true;
      const catalog: CatalogEntry[] = [{ name: "demo-agent", agentDefinition: { command: "mock", args: [] } }];
      const h = loadHostPanel(undefined, undefined, {
        catalog,
        consent: {
          has: () => granted,
          grant: () => { granted = true; },
          revoke: () => { granted = false; },
          flush: async () => undefined,
        },
      });
      try {
        const a = await startChatted(h);
        await h.receive({ command: "chat/draft", chatId: a, text: MULTI });
        granted = false;
        const current = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as { chatId?: string };
        await h.receive({ command: "welcome/click", name: "demo-agent", chatId: current!.chatId });
        const consentView = h.posts.filter((p) => p.t === "view" && p.view === "consent").at(-1);
        assert.ok(consentView);
        catalog[0] = { name: "demo-agent", agentDefinition: { command: "mock", args: ["--changed"] } };
        const accepted = h.posts.length;
        await h.receive({ command: "consent/accept", chatId: consentView!.chatId });
        await flushTwice();
        assert.ok(h.posts.slice(accepted).some((p) => p.t === "notice" && p.code === "consent.identity-changed"));
        const lastView = [...h.posts].reverse().find((p) => p.t === "view") as { view?: string; chatId?: string };
        assert.equal(lastView.view, "show-chat");
        assert.equal(lastView.chatId, a);
      } finally {
        await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
        h.dispose();
      }
    });

    it("closing the focused chat hands the view to a survivor; drafts stay isolated", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = [await startChatted(h), await startChatted(h)]; // b focused
        await activateChat(h, a);
        await h.receive({ command: "chat/draft", chatId: a, text: "alpha" });
        await activateChat(h, b);
        await h.receive({ command: "chat/draft", chatId: b, text: "beta" });
        const rpcBefore = h.rpcCount();
        await requestClose(h, b); // focused; beta draft blocks → Stop/Keep
        // beta is non-empty: the D-03 card decides — Stop closes for real
        await h.receive({ command: "chat/close-stop", chatId: b });
        const last = h.posts.filter((p) => p.t === "view" && p.view === "show-chat").at(-1) as { chatId?: string };
        assert.equal(last.chatId, a, "the survivor keeps the view");
        assert.equal((last as { draft?: string | null }).draft, "alpha", "the survivor's own draft rides the restore");
        assert.equal(h.rpcCount(), rpcBefore, "close/switch is presentation-only (no agent RPC)");
      } finally {
        await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
      }
    });

    it("hidden panel: a background chat's output flags unread; replay + focus clear it once", async () => {
      const h = loadHostPanel();
      try {
        const [a, b] = [await startChatted(h), await startChatted(h)]; // b focused
        h.setViewVisible(false);
        await h.toolsFor(a).mock.emitSessionUpdate("s1", {
          sessionUpdate: "agent_message_chunk",
          messageId: "hidden-1",
          content: { type: "text", text: "while hidden" },
        });
        await flushTwice();
        assert.equal(h.panel.overview.snapshot().cards.find((c) => c.chatId === a)!.unread, true, "hidden output flags the card");
        // Pane recreation replays the focused chat equivalently
        h.disposeView();
        h.reResolve();
        await activateChat(h, a);
        const snap = h.posts.filter((p) => p.t === "snapshot" && p.chatId === a).at(-1) as { firstUnseenItemId?: string | null };
        assert.equal(typeof snap.firstUnseenItemId, "string", "first-unseen rides the replay snapshot (first unseen wins, not the latest)");
        await activateChat(h, b);
        await activateChat(h, a);
        const after = h.posts.filter((p) => p.t === "snapshot" && p.chatId === a).at(-1);
        assert.equal((after as { firstUnseenItemId?: string | null }).firstUnseenItemId, null, "flag consumed once");
      } finally {
        await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
      }
    });

    it("pane recreation (reResolve) replays the current view equivalently: draft and anchor survive", async () => {
      const h = loadHostPanel();
      try {
        const a = await startChatted(h);
        await h.receive({ command: "chat/draft", chatId: a, text: MULTI });
        await h.receive({ command: "chat/anchor", chatId: a, anchorItemId: "p0", pinned: false });
        const rpcBefore = h.rpcCount();
        h.disposeView();
        h.reResolve();
        const view = h.posts.filter((p) => p.t === "view" && p.view === "show-chat" && p.chatId === a).at(-1) as { draft?: string | null; anchorItemId?: string | null };
        assert.ok(view, "recreation replays the chat view");
        assert.equal(view.draft, MULTI, "host-lifetime draft survives recreation");
        assert.equal(view.anchorItemId, "p0", "anchor rides the replay tail");
        assert.equal(h.rpcCount(), rpcBefore, "zero RPC — pure replay");
      } finally {
        await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
      }
    });
  });
});
