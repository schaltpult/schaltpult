// P07: the shared turn/session-meta/restart/recovery frame projections and
// the failed-work outcome mapper. Pure, fast frame-shape pins.

import assert from "node:assert/strict";
import {
  projectSessionMeta,
  projectTurn,
  sessionMetaFactsOf,
  sessionMetaFrame,
} from "../src/presentation/chatSemantics.js";
import { recoveryFrame, restartFrame } from "../src/presentation/recoveryFrames.js";
import { failedWorkViewOutcomeOf } from "../src/webapp/failedWorkView.js";
import { boundedText } from "../src/util/boundedText.js";
import type { BackgroundItemView, ChatHeaderView, HostMessage } from "../src/wire/protocol.js";

const HEADER: ChatHeaderView = {
  title: "Title",
  agent: "Demo Agent",
  directoryLabel: "repo",
  directory: "/ws/repo",
  stateWord: "Running",
};

const chatSource = {
  pendingInteractions: () => [],
  answeredPermissions: () => [],
  answeredElicitations: () => [],
  autoApprove: () => true,
  connectionIdentity: () => undefined,
  sessionOptions: () => undefined,
  availableCommands: () => [{ name: "clear", description: "Clear" }],
  latestUsage: () => ({ used: 5, size: 10 }),
} as unknown as Parameters<typeof projectSessionMeta>[0]["chat"];

const BACKGROUND: readonly BackgroundItemView[] = [
  { key: "b1", kind: "terminal", label: "npm run dev", status: "running" },
  { key: "b2", kind: "tool", label: "Build", status: "running" },
];

describe("shared frame projections (P07)", () => {
  it("projectTurn keeps the panel frame shape, including background and sendNow fallback", () => {
    const state = { turn: { phase: "running" as const }, lifecycle: { phase: "ready" }, forkOffered: true };
    assert.deepEqual(projectTurn("c", state, "Working"), {
      t: "turn",
      chatId: "c",
      phase: "running",
      ready: true,
      stateWord: "Working",
      identity: null,
      sendNowOffered: false,
      sendNowDefault: false,
      forkOffered: true,
    });
    assert.deepEqual(
      projectTurn("c", { turn: { phase: "running" }, lifecycle: { phase: "ready" } }, "Working", {
        background: BACKGROUND,
        hadBackground: true,
        sendNow: { sendNowOffered: () => true, sendNowDefault: () => false },
      }),
      {
        t: "turn",
        chatId: "c",
        phase: "running",
        ready: true,
        stateWord: "Working",
        backgroundText: "2 background tasks",
        backgroundItems: BACKGROUND,
        identity: null,
        sendNowOffered: true,
        sendNowDefault: false,
      },
    );
    assert.deepEqual(
      projectTurn("c", { turn: { phase: "idle" }, lifecycle: { phase: "ready" } }, null, {
        background: [],
        hadBackground: true,
      }),
      {
        t: "turn",
        chatId: "c",
        phase: "idle",
        ready: true,
        stateWord: null,
        backgroundText: "",
        backgroundItems: [],
        identity: null,
        sendNowOffered: false,
        sendNowDefault: false,
      },
    );
    assert.deepEqual(
      projectTurn("c", { turn: { phase: "idle" }, lifecycle: { phase: "ready" } }, null, {
        background: [],
        hadBackground: false,
      }),
      {
        t: "turn",
        chatId: "c",
        phase: "idle",
        ready: true,
        stateWord: null,
        identity: null,
        sendNowOffered: false,
        sendNowDefault: false,
      },
    );
  });

  it("session-meta facts and the projectSessionMeta frame stay one projection", () => {
    const facts = sessionMetaFactsOf(chatSource, "Title", HEADER, undefined, undefined, undefined);
    assert.deepEqual(sessionMetaFrame("c", facts), {
      t: "session-meta",
      chatId: "c",
      bannerTitle: "Title",
      usage: { used: 5, size: 10 },
      availableCommands: [{ name: "clear", description: "Clear" }],
      sessionOptions: null,
      autoApprove: true,
      header: HEADER,
    });
    assert.deepEqual(
      projectSessionMeta({ chatId: "c", chat: chatSource, displayTitle: "Title", header: HEADER, cachedOptions: undefined, cachedCommands: undefined, hiddenOptions: undefined }),
      sessionMetaFrame("c", facts),
    );
    assert.deepEqual(
      projectSessionMeta({ chatId: "c", chat: undefined, displayTitle: "Title", header: HEADER, cachedOptions: undefined, cachedCommands: undefined, hiddenOptions: undefined }),
      {
        t: "session-meta",
        chatId: "c",
        bannerTitle: "Title",
        usage: null,
        availableCommands: null,
        sessionOptions: null,
        autoApprove: false,
        header: HEADER,
      },
    );
  });

  it("restart and recovery builders omit absent confirmation flags and keep field values", () => {
    assert.deepEqual(
      restartFrame({ chatId: "c", agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/ws", confirmRestart: false }),
      { t: "restart", chatId: "c", agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/ws" },
    );
    assert.deepEqual(
      restartFrame({ chatId: "c", agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/ws", confirmRestart: true }),
      { t: "restart", chatId: "c", agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/ws", confirmRestart: true },
    );
    assert.deepEqual(
      recoveryFrame({ chatId: "c", kind: "gone", agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/ws", confirmNewSession: false }),
      { t: "recovery", chatId: "c", kind: "gone", agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/ws" },
    );
    assert.deepEqual(
      recoveryFrame({ chatId: "c", kind: "gone", agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/ws", confirmNewSession: true }),
      { t: "recovery", chatId: "c", kind: "gone", agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/ws", confirmNewSession: true },
    );
  });

  it("failedWorkViewOutcomeOf maps every wire outcome with the view's defaults", () => {
    const frame = (extra: Partial<Extract<HostMessage, { t: "failed-work-outcome" }>>): Extract<HostMessage, { t: "failed-work-outcome" }> => ({
      t: "failed-work-outcome",
      chatId: "c",
      recoveryId: "r1",
      ...extra,
    } as Extract<HostMessage, { t: "failed-work-outcome" }>);
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "recovered" }), "i1"), {
      kind: "recovered",
      itemId: "i1",
      recoveryId: "r1",
      destination: "draft",
      resolution: "direct",
    });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "recovered", destination: "retained", resolution: "append" }), "i1"), {
      kind: "recovered",
      itemId: "i1",
      recoveryId: "r1",
      destination: "retained",
      resolution: "append",
    });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "discarded" }), "i1"), { kind: "discarded", itemId: "i1", recoveryId: "r1" });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "retried" }), "i1"), { kind: "retried", itemId: "i1", recoveryId: "r1" });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "pending" }), "i1"), { kind: "pending", itemId: "i1", recoveryId: "r1" });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "conflict", destination: "retained", destinationRevision: 3 }), "i1"), {
      kind: "conflict",
      itemId: "i1",
      recoveryId: "r1",
      destination: "retained",
      destinationRevision: 3,
    });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "conflict" }), "i1"), {
      kind: "conflict",
      itemId: "i1",
      recoveryId: "r1",
      destination: "draft",
    });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "failed" }), "i1"), {
      kind: "failed",
      itemId: "i1",
      reason: "unknown",
      recoveryId: "r1",
    });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "failed", reason: "" }), "i1"), {
      kind: "failed",
      itemId: "i1",
      reason: "",
      recoveryId: "r1",
    });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "refused", reason: "" }), "i1"), {
      kind: "refused",
      itemId: "i1",
      reason: "unknown",
      recoveryId: "r1",
    });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "refused", reason: "origin-gone" }), "i1"), {
      kind: "refused",
      itemId: "i1",
      reason: "origin-gone",
      recoveryId: "r1",
    });
    assert.deepEqual(failedWorkViewOutcomeOf(frame({ kind: "unknown" }), "i1"), { kind: "unknown", itemId: "i1", recoveryId: "r1" });
    assert.deepEqual(
      failedWorkViewOutcomeOf(frame({ kind: "surprise" as never }), "i1"),
      { kind: "refused", itemId: "i1", reason: "unknown", recoveryId: "r1" },
    );
  });

  it("boundedText collapses whitespace, trims, slices and treats empty as absent", () => {
    assert.equal(boundedText("  a \n\t b  ", 20), "a b");
    assert.equal(boundedText("abcdef", 3), "abc");
    assert.equal(boundedText("   \n\t ", 10), undefined);
    assert.equal(boundedText(42, 10), undefined);
    assert.equal(boundedText(undefined, 10), undefined);
    assert.equal(boundedText("", 10), undefined);
  });
});
