// Extracted from ./agentOverviewContract.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.3-02 (AO-03/AO-08): the §11.4 overview wire contract — browser-safe
// snapshot DTOs plus the narrow intent command union. Type-level only
// assertions here; runtime validation lives in overviewIntentValidator.

import assert from "node:assert/strict";
import type {
  CardConfirmation,
  CardSummary,
  ChildRowSummary,
  OverviewIdleGroupSummary,
  OverviewHostMessage,
  OverviewIntentCommand,
  OverviewSnapshot,
} from "../src/agentOverview/contract.js";
import { type OverviewIntentVerdict } from "../src/agentOverview/overviewIntentValidator.js";

const establishedCard: CardSummary = {
  chatId: "chat-2",
  title: "Refactor the panel",
  agentDisplayName: "Claude",
  agentKey: "claude",
  directoryLabel: "acpgui",
  directoryFull: "/home/buz/code/acpgui",
  primary: "working",
  unread: false,
  draft: true,
  permittedActions: ["rename", "cancel-turn", "stop-and-close", "new-with-agent"],
  session: { state: "established", sessionId: "sess-9" },
};

const provisionalCard: CardSummary = {
  chatId: "chat-3",
  title: "Conversation 3",
  agentDisplayName: "Gemini",
  agentKey: "gemini",
  directoryLabel: "other",
  directoryFull: "/home/buz/code/other",
  primary: "needs-input",
  detail: "1 permission",
  unread: true,
  draft: false,
  permittedActions: ["rename", "stop-and-close"],
  session: { state: "provisional" },
};

const fullSnapshot: OverviewSnapshot = {
  overviewRev: 7,
  selection: { t: "conversation", chatId: "chat-2" },
  cards: [establishedCard, provisionalCard],
  counts: { open: 2, working: 1, needsInput: 1 },
  confirmations: [{ chatId: "chat-3", hasDraft: false }],
};

const emptySnapshot: OverviewSnapshot = {
  overviewRev: 8,
  selection: { t: "none" },
  cards: [],
  counts: { open: 0 },
};

describe("agentOverviewContract", () => {
  describe("snapshot shape (§11.4)", () => {
    it("accepts a full example snapshot", () => {
      assert.equal(fullSnapshot.overviewRev, 7);
      assert.equal(fullSnapshot.selection.t, "conversation");
      assert.equal(fullSnapshot.cards.length, 2);
      assert.deepEqual(fullSnapshot.confirmations, [{ chatId: "chat-3", hasDraft: false }]);
    });

    it("accepts the explicit empty state (selection none, zero counts)", () => {
      assert.equal(emptySnapshot.selection.t, "none");
      assert.equal(emptySnapshot.counts.open, 0);
      assert.equal(emptySnapshot.counts.working, undefined);
    });

    it("host message wraps the snapshot under t: overview", () => {
      const message: OverviewHostMessage = { t: "overview", snapshot: fullSnapshot };
      assert.equal(message.t, "overview");
      assert.equal(message.snapshot.cards[0]!.chatId, "chat-2");
    });
  });

  describe("absent state is explicit (§11.4)", () => {
    it("selection none and conversation are distinct tagged states", () => {
      const none: OverviewSnapshot["selection"] = { t: "none" };
      const conversation: OverviewSnapshot["selection"] = { t: "conversation", chatId: "chat-2" };
      assert.notEqual(none.t, conversation.t);
    });

    it("session identity is provisional vs established — never an empty string id", () => {
      assert.equal(provisionalCard.session?.state, "provisional");
      if (establishedCard.session?.state === "established") {
        assert.ok(establishedCard.session.sessionId.length > 0);
      } else {
        assert.fail("established session identity lost its state tag");
      }
    });
  });

  describe("CardSummary carries summaries only (T-06.3-02)", () => {
    it("rejects transcript-bearing fields at compile time", () => {
      // @ts-expect-error — transcripts must never fit a card summary (§11.4)
      const withTranscript: CardSummary = { ...establishedCard, transcript: [] };
      void withTranscript;
    });

    it("rejects process-bearing fields at compile time", () => {
      // @ts-expect-error — process handles must never fit a card summary (§11.4)
      const withProcess: CardSummary = { ...establishedCard, childProcess: {} };
      void withProcess;
    });

    it("permits the §11.4 intent commands plus the §14.4 local-UI signal only", () => {
      const commands: readonly OverviewIntentCommand[] = [
        "overview/ready",
        "overview/local-ui",
        "overview/activate",
        "overview/find",
        "overview/start",
        "overview/next-input",
        "overview/rename",
        "overview/cancel-turn",
        "overview/close-request",
        "overview/close-confirm",
        "overview/close-cancel",
      ];
      assert.equal(commands.length, 11);
    });
  });

  describe("confirmation shape (§10.4)", () => {
    it("names the affected chat and whether a draft would be lost", () => {
      const confirmation: CardConfirmation = { chatId: "chat-2", hasDraft: true };
      assert.deepEqual(confirmation, { chatId: "chat-2", hasDraft: true });
    });
  });

describe("idle-group wire shape (22-02, IDLE-01)", () => {
  const idleGroup: OverviewIdleGroupSummary = {
    groupId: "ig:root",
    label: "Inactive subagents (2)",
    count: 2,
  };
  const workingChild: ChildRowSummary = {
    childId: "c1",
    title: "Child c1",
    stateLabel: "Running",
    workStateTag: "running",
    errorTag: false,
    unread: false,
    needsInput: false,
    cancelPermitted: false,
    depth: 1,
    ancestorTitles: [],
    ancestorIds: [],
    hidden: false,
  };
  const { stateLabel: _groupState, ...groupRowFacts } = workingChild;
  const groupRow: ChildRowSummary = {
    ...groupRowFacts,
    childId: "ig:root",
    title: "Inactive subagents (2)",
    idleGroupId: "ig:root",
    idleGroup,
  };
  const groupedChild: ChildRowSummary = {
    ...workingChild,
    childId: "c2",
    stateLabel: "Idle · finished",
    workStateTag: "idle",
    idleGroupId: "ig:root",
  };

  it("group summary is a plain object with exactly groupId, label, count — no other aggregates", () => {
    assert.deepEqual(Object.keys(idleGroup).sort(), ["count", "groupId", "label"]);
    assert.ok(Object.getPrototypeOf(idleGroup) === Object.prototype, "plain object — no Map/Set/class");
  });

  it("the label is host-computed count-only copy — exactly `Inactive subagents (n)`", () => {
    assert.equal(idleGroup.label, "Inactive subagents (2)");
    assert.equal(groupRow.title, "Inactive subagents (2)", "group row title carries the label verbatim");
    assert.equal(groupRow.stateLabel, undefined, "group row carries no per-row state label");
  });

  it("grouped child rows carry the group reference; the group row carries the summary", () => {
    assert.equal(groupedChild.idleGroupId, "ig:root", "grouped child references its group");
    assert.equal(groupedChild.idleGroup, undefined, "grouped child carries no group summary of its own");
    assert.deepEqual(groupRow.idleGroup, idleGroup, "the group row alone carries the summary");
  });

  it("261107-bpt: an inactive row without a confirmed idle outcome carries NO stateLabel key", () => {
    const { stateLabel: _drop, ...facts } = workingChild;
    const unlabeled: ChildRowSummary = {
      ...facts,
      childId: "c3",
      workStateTag: "running",
      historical: true,
      idleGroupId: "ig:root",
    };
    assert.equal(Object.keys(unlabeled).includes("stateLabel"), false,
      "the key is absent entirely — the renderer renders no state slot");
    assert.ok(!JSON.stringify(unlabeled).includes("undefined"), "JSON-stable wire — never an undefined state label");
    void groupedChild;
  });

  it("locks stable key order and JSON-roundtrip determinism (publish dedup)", () => {
    assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(idleGroup))), ["groupId", "label", "count"],
      "stable key order — byte-identical JSON for identical state");
    const row = JSON.parse(JSON.stringify(groupRow)) as ChildRowSummary;
    assert.deepEqual(Object.keys(row).slice(-2), ["idleGroupId", "idleGroup"],
      "idle fields ride last, spread-conditional (no undefined-valued keys)");
    assert.deepEqual(row.idleGroup, idleGroup);
  });
});

  describe("validateOverviewIntent", () => {
      const state = {
        openChatIds: ["chat-1", "chat-2"],
        restartOfferedChatIds: ["chat-1"],
        childIdsByChat: { "chat-1": ["c1", "ig:root"] } as Record<string, readonly string[]>,
      };

    it("verdicts form an accepted/rejected union with a reason string", () => {
      const accepted: OverviewIntentVerdict = { accepted: true, intent: { command: "overview/ready" } };
      const rejected: OverviewIntentVerdict = { accepted: false, reason: "unknown command" };
      assert.equal(accepted.accepted, true);
      assert.equal(typeof rejected.reason, "string");
    });
  });
});
