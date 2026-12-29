// The displayed chat's facts, applied without a DOM: scope guards, what each
// frame reports as changed, and the resets of a presentation.

import assert from "node:assert/strict";
import {
  applyAttachments,
  applyAttachmentsUnavailable,
  applyInteractions,
  applyLoadOverlay,
  applyOptionError,
  applyQueuedPrompts,
  applyRecovery,
  applyRestart,
  applySessionMeta,
  applyTurn,
  applyTurnHealth,
  applyUrlOpenResult,
  chatSeedOf,
  createChatModel,
  dropForeignRecovery,
  frameInScope,
  headerPatchOf,
  noteCrashRow,
  presentChat,
  presentChild,
  type ChatModel,
  type HostFrame,
} from "../src/client/chatModel.js";

const CHAT = "chat-1";

function shown(): ChatModel {
  const model = createChatModel();
  presentChat(model, CHAT, chatSeedOf({ bannerTitle: "First" }));
  return model;
}

const turn = (phase: string, extra: Partial<HostFrame<"turn">> = {}): HostFrame<"turn"> =>
  ({ t: "turn", chatId: CHAT, phase, ...extra }) as HostFrame<"turn">;

const modelOption = (currentValue: string, values: string[]) => ({
  source: "configOptions" as const,
  options: [{ id: "model", name: "Model", currentValue, values: values.map(value => ({ value, label: value })) }],
});

const permission = (interactionId: string) => ({ kind: "permission", interactionId }) as unknown as HostFrame<"interactions">["interactions"][number];
const question = (interactionId: string) => ({ kind: "elicitation", interactionId }) as unknown as HostFrame<"interactions">["interactions"][number];

const recovery = (kind: string, extra = {}) =>
  ({ t: "recovery", chatId: CHAT, kind, agentName: "a", agentDisplayName: "A", cwd: "/w", ...extra }) as HostFrame<"recovery">;
const restart = (confirmRestart?: boolean, chatId = CHAT) =>
  ({ t: "restart", chatId, agentName: "a", agentDisplayName: "A", cwd: "/w", ...(confirmRestart === undefined ? {} : { confirmRestart }) }) as HostFrame<"restart">;

describe("client chat model", () => {
  it("a frame of another chat changes nothing", () => {
    const model = shown();
    const before = structuredClone(model);
    const chatId = "chat-2";
    assert.equal(applyTurn(model, { ...turn("running"), chatId }), undefined);
    assert.equal(applySessionMeta(model, { t: "session-meta", chatId, bannerTitle: "x", usage: null } as HostFrame<"session-meta">), undefined);
    assert.equal(applyLoadOverlay(model, { t: "load/overlay", chatId, up: true } as HostFrame<"load/overlay">), false);
    assert.equal(applyInteractions(model, { t: "interactions", chatId, interactions: [permission("p")] }), false);
    assert.equal(applyUrlOpenResult(model, { t: "url-open-result", chatId, interactionId: "i", ok: false } as HostFrame<"url-open-result">), false);
    assert.equal(applyAttachments(model, { t: "chat-attachments", chatId, supported: true, attachments: [] }), false);
    assert.equal(applyQueuedPrompts(model, { t: "queued-prompts", chatId, count: 1, items: [] }), false);
    assert.equal(applyRecovery(model, { ...recovery("gone"), chatId }), undefined);
    assert.equal(applyRestart(model, restart(true, chatId)), undefined);
    assert.equal(applyTurnHealth(model, { t: "turn-health", chatId, health: null, dismissed: false }), false);
    assert.equal(applyOptionError(model, { t: "option-error", chatId } as HostFrame<"option-error">), false);
    assert.deepEqual(model, before);
  });

  it("transcript frames belong to the displayed child or to the root, never both", () => {
    const model = shown();
    assert.equal(frameInScope(model, { chatId: CHAT }), true);
    assert.equal(frameInScope(model, { chatId: CHAT, childId: "c1" }), false);
    presentChild(model, CHAT, "c1");
    assert.equal(frameInScope(model, { chatId: CHAT }), false);
    assert.equal(frameInScope(model, { chatId: CHAT, childId: "c1" }), true);
    assert.equal(frameInScope(model, { chatId: CHAT, childId: "c2" }), false);
    assert.equal(applyRecovery(model, recovery("gone")), undefined, "root cards never render while a child is displayed");
  });

  it("turn frames carry the cancel identity and report readiness and new turns", () => {
    const model = shown();
    const identity = { generation: 2, turnToken: 7 };
    assert.deepEqual(applyTurn(model, turn("running", { identity, sendNowOffered: true })), { readyChanged: false, newTurn: true });
    assert.deepEqual(model.session.turnIdentity, identity);
    assert.equal(model.session.sendNowOffered, true);
    assert.deepEqual(applyTurn(model, turn("cancelRequested", { identity })), { readyChanged: false, newTurn: false });
    assert.equal(model.session.cancelling, true);
    assert.deepEqual(applyTurn(model, turn("idle", { ready: false })), { readyChanged: true, newTurn: false });
    assert.equal(model.session.turnIdentity, null);
    assert.equal(model.session.cancelling, false);
    assert.equal(model.session.crashed, true);
    assert.equal(model.session.sendNowOffered, true, "an absent fact keeps the last one");
  });

  it("waiting is part of a turn: only leaving idle starts a new one", () => {
    const model = shown();
    const next = (phase: string): boolean => applyTurn(model, turn(phase))!.newTurn;
    assert.equal(next("waiting"), true, "idle -> waiting starts a turn");
    assert.equal(next("running"), false, "waiting -> running is the same turn");
    assert.equal(next("waiting"), false, "running -> waiting is the same turn");
    assert.equal(next("cancelRequested"), false, "waiting -> cancelRequested is the same turn");
    assert.equal(next("idle"), false, "the turn ends");
    assert.equal(next("waiting"), true, "a later turn starts a new one");
    assert.equal(next("idle"), false);
    assert.equal(next("running"), true);
  });

  it("a session-meta push renames the banner, and a turn frame projects its header patch", () => {
    const model = shown();
    applySessionMeta(model, { t: "session-meta", chatId: CHAT, bannerTitle: "Renamed", usage: null } as HostFrame<"session-meta">);
    assert.equal(model.session.bannerText, "Renamed");
    applySessionMeta(model, { t: "session-meta", chatId: CHAT, usage: null } as HostFrame<"session-meta">);
    assert.equal(model.session.bannerText, "Renamed", "a frame without a banner title keeps the current one");
    const account = { text: "Not signed in", accounts: [], signIn: true, signOut: false };
    assert.deepEqual(headerPatchOf(turn("running", { stateWord: "Running", account, forkOffered: true })), {
      stateWord: "Running", account, forkOffered: true,
    });
    assert.deepEqual(headerPatchOf(turn("idle", { stateWord: null, account: null })), { account: null });
  });

  it("an options push confirms, keeps or drops each optimistic pick", () => {
    const model = shown();
    const push = (sessionOptions: ReturnType<typeof modelOption>) =>
      applySessionMeta(model, { t: "session-meta", chatId: CHAT, bannerTitle: "First", usage: null, sessionOptions } as HostFrame<"session-meta">);
    model.session.pendingPicks = { model: "b" };
    assert.deepEqual(push(modelOption("a", ["a", "b"])), { optionsChanged: true });
    assert.deepEqual(model.session.pendingPicks, { model: "b" }, "not confirmed yet");
    push(modelOption("b", ["a", "b"]));
    assert.deepEqual(model.session.pendingPicks, {}, "confirmed");
    model.session.pendingPicks = { model: "c", gone: "x" };
    push(modelOption("a", ["a", "b"]));
    assert.deepEqual(model.session.pendingPicks, {}, "no longer offered");
    model.session.pendingPicks = { model: "b" };
    assert.equal(applyOptionError(model, { t: "option-error", chatId: CHAT } as HostFrame<"option-error">), true);
    assert.deepEqual(model.session.pendingPicks, {});
  });

  it("an interactions push replaces every card and the retained form values", () => {
    const model = shown();
    applyInteractions(model, { t: "interactions", chatId: CHAT, interactions: [permission("p1"), question("q1")], partialForms: { q1: { name: "x" } }, autoApprove: true });
    assert.deepEqual(model.interactions.permissionPending.map(card => card.interactionId), ["p1"]);
    assert.deepEqual(model.interactions.pendingElicitations.map(card => card.interactionId), ["q1"]);
    assert.deepEqual(model.interactions.partialForms, { q1: { name: "x" } });
    assert.equal(model.interactions.autoApprove, true);
    applyInteractions(model, { t: "interactions", chatId: CHAT, interactions: [] });
    assert.deepEqual(model.interactions.permissionPending, []);
    assert.deepEqual(model.interactions.partialForms, {});
    assert.equal(model.interactions.autoApprove, false);
  });

  it("an opener failure stays until the same interaction opens", () => {
    const model = shown();
    const result = (ok: boolean) => ({ t: "url-open-result", chatId: CHAT, interactionId: "i", ok }) as HostFrame<"url-open-result">;
    applyUrlOpenResult(model, result(false));
    assert.deepEqual(model.interactions.urlOpenFailures, { i: { reason: "opener failed", times: 1 } });
    applyUrlOpenResult(model, result(false));
    assert.deepEqual(model.interactions.urlOpenFailures, { i: { reason: "opener failed", times: 2 } }, "the same reason again is a new failure");
    applyUrlOpenResult(model, result(true));
    assert.deepEqual(model.interactions.urlOpenFailures, {});
  });

  it("a refused attachment is marked in place and reported once", () => {
    const model = shown();
    applyAttachments(model, { t: "chat-attachments", chatId: CHAT, supported: true, attachments: [{ id: "a", name: "a", pending: true }, { id: "b", name: "b" }] });
    const refused = { t: "attachments-unavailable", chatId: CHAT, ids: ["a"], reason: "restart" } as HostFrame<"attachments-unavailable">;
    assert.equal(applyAttachmentsUnavailable(model, refused), true);
    assert.deepEqual(model.compose.attachments, [
      { id: "a", name: "a", state: "unavailable", reason: "restart", pending: false },
      { id: "b", name: "b" },
    ]);
    assert.equal(applyAttachmentsUnavailable(model, refused), false);
  });

  it("a queue push carries its optional facts only when the host sent them", () => {
    const model = shown();
    applyQueuedPrompts(model, { t: "queued-prompts", chatId: CHAT, count: 0, items: [], sendNowDefault: true });
    assert.deepEqual(model.compose.queuedPrompts, { count: 0, items: [] });
    assert.equal(model.session.sendNowDefault, true);
    applyQueuedPrompts(model, { t: "queued-prompts", chatId: CHAT, count: 0, items: [], paused: true, live: true });
    assert.deepEqual(model.compose.queuedPrompts, { count: 0, items: [], paused: true, live: true });
  });

  it("recovery and restart report only the transition that arms a confirmation", () => {
    const model = shown();
    assert.deepEqual(applyRecovery(model, recovery("gone")), { confirmOpened: false });
    assert.deepEqual(applyRecovery(model, recovery("gone", { confirmNewSession: true })), { confirmOpened: true });
    assert.deepEqual(applyRecovery(model, recovery("gone", { confirmNewSession: true })), { confirmOpened: false });
    applyRecovery(model, recovery("none"));
    assert.equal(model.recovery.recoveryCard, null);
    assert.deepEqual(applyRestart(model, restart(true)), { armed: true });
    assert.deepEqual(applyRestart(model, restart(true)), { armed: false });
    assert.deepEqual(applyRestart(model, restart()), { armed: false });
    assert.equal(model.recovery.restartState, null);
  });

  it("switching chats resets the chat's facts but keeps recovery facts of the chat they name", () => {
    const model = shown();
    noteCrashRow(model);
    applyRecovery(model, recovery("gone"));
    applyInteractions(model, { t: "interactions", chatId: CHAT, interactions: [permission("p1")] });
    presentChat(model, CHAT, chatSeedOf({ bannerTitle: "First" }));
    dropForeignRecovery(model, CHAT);
    assert.equal(model.recovery.recoveryCard?.kind, "gone");
    assert.equal(model.session.crashSeen, false);
    assert.deepEqual(model.interactions.permissionPending, []);
    presentChat(model, "chat-2", chatSeedOf({ bannerTitle: "Second" }));
    dropForeignRecovery(model, "chat-2");
    assert.equal(model.recovery.recoveryCard, null);
    assert.equal(model.session.bannerText, "Second");
  });
});
