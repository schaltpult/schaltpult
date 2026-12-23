// Messages refactor 4D: the card headlines the host raises (recovery, sign-in,
// restart lease, subagent recovery). Pure: the real MessageCenter over an in-memory
// dismissal store, an injected clock, no DOM. The copy and anchor assertions are the
// ones the client adapter's card tests made before the headlines moved to the host.
import assert from "node:assert/strict";
import {
  CARD_AUTH,
  CARD_AUTH_ROW,
  CARD_CHILD_RECOVERY,
  CARD_RECOVERY,
  CARD_RESTART,
  authCardKey,
  childRecoveryKey,
  createCardObserver,
  recoveryCardKey,
  restartCardKey,
  syncAuthMessage,
  syncRecoveryMessage,
} from "../src/messages/cardMessages.js";
import { hostStatusSink } from "../src/messages/deliveryMessages.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import type { MessageFrame, PublishTarget } from "../src/messages/messageCenter.js";
import { createMemoryDismissalStore } from "./support/memoryDismissals.js";
import type { RecoveryKind } from "../src/wire/protocol.js";
import type { HostMessage } from "../src/wire/protocol.js";
import { recoveryCopy } from "../src/presentation/recoveryCopy.js";

function fixture() {
  const published: { frame: MessageFrame; target: PublishTarget | undefined }[] = [];
  const center = createMessageCenter({
    now: () => 1_000_000,
    dismissals: createMemoryDismissalStore(() => 1_000_000),
    publish: (frame, target) => { published.push({ frame, target }); },
  });
  const sink = hostStatusSink(center);
  const live = (): string[] => center.snapshot({}).map((message) => message.key).sort();
  return { center, sink, published, live };
}

const CHAT = { kind: "chat", chatId: "c" } as const;

describe("card messages (4D)", () => {
  describe("recovery", () => {
    const base = { agentName: "claude", agentDisplayName: "Claude", cwd: "/work" };

    it("is a sticky needs-action entry with the card's own headline and a Go to anchor, per kind", () => {
      const f = fixture();
      for (const kind of ["open-failed", "restore-failed", "unsupported", "gone"] as const) {
        syncRecoveryMessage(f.sink, "c", { kind, agent: "Claude", cwd: "/work" });
        const message = f.center.get(recoveryCardKey("c"))!;
        assert.equal(message.text, recoveryCopy({ ...base, kind }), kind);
        assert.equal(message.code, `recovery.${kind}`);
        assert.equal(message.lifetime, "sticky");
        assert.equal(message.needsAction, true);
        assert.equal(message.dismissible, false);
        assert.deepEqual(message.anchor, { kind: "card", cardId: CARD_RECOVERY });
        assert.deepEqual(message.scope, CHAT);
        assert.equal(message.key, "card:recovery:c");
      }
      assert.deepEqual(f.live(), ["card:recovery:c"], "one entry per chat: the kind replaces the kind");
    });

    it("withdraws when the card state goes to none", () => {
      const f = fixture();
      syncRecoveryMessage(f.sink, "c", { kind: "gone", agent: "Claude", cwd: "/work" });
      syncRecoveryMessage(f.sink, "c", { kind: "none", agent: "Claude", cwd: "/work" });
      assert.deepEqual(f.live(), []);
      assert.equal(f.published.at(-1)?.frame.t, "message/clear");
    });

    it("re-deriving the same state publishes nothing and counts no repeat", () => {
      const f = fixture();
      const card = { kind: "gone" as RecoveryKind, agent: "Claude", cwd: "/work" };
      syncRecoveryMessage(f.sink, "c", card);
      syncRecoveryMessage(f.sink, "c", card);
      syncRecoveryMessage(f.sink, "c", card);
      assert.equal(f.published.length, 1);
      assert.equal(f.center.get(recoveryCardKey("c"))!.count, undefined);
    });

    it("clearing a card that never showed publishes nothing", () => {
      const f = fixture();
      syncRecoveryMessage(f.sink, "c", { kind: "none", agent: "Claude", cwd: "/work" });
      assert.equal(f.published.length, 0);
    });
  });

  describe("auth", () => {
    it("is the card's title for every state with a Go to anchor, the sign-in row for dismissed", () => {
      const titles: Record<string, string> = {
        "waiting-pick": "Sign-in required. Choose a method:",
        "agent-running": "Authenticating…",
        "manual-waiting": "Manual sign-in required.",
        "setup-failed": "Could not start sign-in. Retry sign-in or cancel.",
        "terminal-waiting": "Waiting for sign-in in the terminal…",
      };
      const f = fixture();
      for (const [state, title] of Object.entries(titles)) {
        syncAuthMessage(f.sink, "c", { state: state as never });
        const message = f.center.get(authCardKey("c"))!;
        assert.equal(message.text, title, state);
        assert.deepEqual(message.anchor, { kind: "card", cardId: CARD_AUTH }, state);
        assert.equal(message.lifetime, "sticky");
        assert.equal(message.needsAction, true);
        assert.equal(message.code, "auth.card");
      }
      syncAuthMessage(f.sink, "c", { state: "auth-failed", failure: "establishment-failed" });
      assert.equal(f.center.get(authCardKey("c"))!.text, "Establishment did not complete.");
      syncAuthMessage(f.sink, "c", { state: "auth-failed", failure: "method-failed" });
      assert.equal(f.center.get(authCardKey("c"))!.text, "Sign-in did not complete.");
      syncAuthMessage(f.sink, "c", { state: "dismissed" });
      const row = f.center.get(authCardKey("c"))!;
      assert.equal(row.text, "Sign-in required.");
      assert.deepEqual(row.anchor, { kind: "card", cardId: CARD_AUTH_ROW });
    });

    it("withdraws for the none state and for a retired flow", () => {
      const f = fixture();
      syncAuthMessage(f.sink, "c", { state: "waiting-pick" });
      syncAuthMessage(f.sink, "c", { state: "none" });
      assert.deepEqual(f.live(), []);
      syncAuthMessage(f.sink, "c", { state: "agent-running" });
      syncAuthMessage(f.sink, "c", undefined);
      assert.deepEqual(f.live(), []);
    });
  });

  describe("per-view cards (observer)", () => {
    function observer(tabId?: string, kinds: Record<string, RecoveryKind> = {}) {
      const f = fixture();
      const cards = createCardObserver({
        sink: f.sink,
        ...(tabId === undefined ? {} : { tabId }),
        recoveryKindOf: (chatId) => kinds[chatId] ?? "none",
      });
      return { ...f, cards };
    }
    const restart = (chatId: string, confirm: boolean): HostMessage => ({
      t: "restart", chatId, agentName: "claude", agentDisplayName: "Claude", cwd: "/work", ...(confirm ? { confirmRestart: true } : {}),
    });
    const child = (kind: string, text: string, childId = "k"): HostMessage => ({ t: "child-recovery", chatId: "c", childId, kind, text } as HostMessage);
    const showChat = (chatId: string): HostMessage => ({ t: "view", view: "show-chat", chatId, cwd: "/work" });

    it("restart: the armed lease's headline with a Go to anchor, withdrawn when unarmed", () => {
      const f = observer();
      f.cards.observe(restart("c", true));
      const message = f.center.get(restartCardKey("c"))!;
      assert.equal(message.text, "Restart Claude in /work? The running turn stops immediately.");
      assert.equal(message.lifetime, "sticky");
      assert.equal(message.needsAction, undefined, "the user armed it themselves");
      assert.deepEqual(message.anchor, { kind: "card", cardId: CARD_RESTART });
      f.cards.observe(restart("c", true));
      assert.equal(f.published.length, 1, "the same frame again changes nothing");
      f.cards.observe(restart("c", false));
      assert.deepEqual(f.live(), []);
    });

    it("restart: an open recovery card owns the headline", () => {
      const f = observer(undefined, { c: "gone" });
      f.cards.observe(restart("c", true));
      assert.deepEqual(f.live(), []);
    });

    it("child recovery: structural kinds raise the host's sentence, staging and none clear it", () => {
      const f = observer();
      f.cards.observe(child("failed", "Could not restore. This subagent view is read-only."));
      const failed = f.center.get(childRecoveryKey("c", "k"))!;
      assert.equal(failed.text, "Could not restore. This subagent view is read-only.");
      assert.equal(failed.severity, "warning");
      assert.deepEqual(failed.scope, { kind: "chat", chatId: "c", childId: "k" });
      assert.deepEqual(failed.anchor, { kind: "card", cardId: CARD_CHILD_RECOVERY });
      f.cards.observe(child("retired", "This subagent is no longer available. Open an ancestor to choose another conversation."));
      assert.equal(f.center.get(childRecoveryKey("c", "k"))!.severity, "info");
      f.cards.observe(child("staging", "Restoring this conversation."));
      assert.deepEqual(f.live(), [], "staging is progress, not a condition");
      f.cards.observe(child("unavailable", "This subagent's transcript is unavailable."));
      f.cards.observe(child("none", ""));
      assert.deepEqual(f.live(), []);
    });

    it("a view change withdraws what the new view does not show", () => {
      const f = observer();
      f.cards.observe(restart("c", true));
      f.cards.observe(child("failed", "x. This subagent view is read-only."));
      // The same root shown again keeps its lease and drops the subagent banner.
      f.cards.observe(showChat("c"));
      assert.deepEqual(f.live(), [restartCardKey("c")]);
      // Another chat drops the lease.
      f.cards.observe(showChat("d"));
      assert.deepEqual(f.live(), []);

      f.cards.observe(restart("d", true));
      f.cards.observe({ t: "view", view: "show-child", chatId: "d", childId: "k", cwd: "/work" } as HostMessage);
      assert.deepEqual(f.live(), [], "the restricted child view shows no root card");
      f.cards.observe(child("failed", "x. This subagent view is read-only.", "k"));
      f.cards.observe({ t: "view", view: "show-child", chatId: "c", childId: "k", cwd: "/work" } as HostMessage);
      assert.deepEqual(f.live(), [childRecoveryKey("c", "k")], "that child is the one shown");
      f.cards.observe({ t: "view", view: "show-child", chatId: "c", childId: "other", cwd: "/work" } as HostMessage);
      assert.deepEqual(f.live(), []);
    });

    it("leaving the chat view for the launcher withdraws every card", () => {
      const f = observer();
      f.cards.observe(restart("c", true));
      f.cards.observe({ t: "view", view: "welcome", catalog: { entries: [] } } as unknown as HostMessage);
      assert.deepEqual(f.live(), []);
    });

    it("retire withdraws everything the view raised", () => {
      const f = observer();
      f.cards.observe(restart("c", true));
      f.cards.observe(child("failed", "x. This subagent view is read-only."));
      f.cards.retire();
      assert.deepEqual(f.live(), []);
    });

    it("a web tab's cards are for that tab only and keyed apart from another tab's", () => {
      const f = observer("tab-1");
      f.cards.observe(restart("c", true));
      const entry = f.published[0]!;
      assert.equal(entry.target?.targetTabId, "tab-1");
      assert.equal(restartCardKey("c", "tab-1"), "card:restart:tab-1:c");
      assert.notEqual(restartCardKey("c", "tab-1"), restartCardKey("c", "tab-2"));
      assert.deepEqual(f.center.snapshot({ tabId: "tab-1" }).map((m) => m.key), [restartCardKey("c", "tab-1")]);
      assert.deepEqual(f.center.snapshot({ tabId: "tab-2" }), [], "another tab sees nothing");
    });

    it("ignores frames that are not cards", () => {
      const f = observer();
      f.cards.observe({ t: "turn" } as unknown as HostMessage);
      assert.equal(f.published.length, 0);
    });
  });
});
