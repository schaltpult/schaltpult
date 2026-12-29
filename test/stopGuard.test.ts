import assert from "node:assert/strict";
import { captureChatStop, captureStop, createStopGuard, type StopCaptureInput } from "../src/application/stopGuard.js";
import { createPromptQueue } from "../src/chat/promptQueue.js";

const idle: StopCaptureInput = {
  chatId: "chat",
  generation: 3,
  lifecycle: "ready",
  turn: { phase: "idle" },
  requests: [],
  queue: [],
  draft: { kind: "absent" },
};

const withDraft = (text = "unsent"): StopCaptureInput => ({
  ...idle,
  draft: { kind: "present", text },
});

describe("40-14 stop guard — one conversation-scoped decision", () => {
  it("detects a no-work idle stop without asking", () => {
    const guard = createStopGuard();
    const verdict = guard.request(captureStop(idle));
    assert.equal(verdict.kind, "safe");
    assert.equal(guard.pending("chat"), undefined);
  });

  it("asks before discarding queued prompts on an otherwise idle conversation", () => {
    const guard = createStopGuard();
    assert.equal(guard.request(captureStop({ ...idle, queue: ["q1"] })).kind, "confirmation");
  });

  it("shares one pending decision for identical repeats and renews changed consequences", () => {
    const guard = createStopGuard();
    assert.equal(guard.request(captureStop(withDraft())).kind, "confirmation");
    assert.equal(guard.request(captureStop(withDraft())).kind, "duplicate");
    assert.equal(guard.pending("chat")?.draft, "present");

    // a running turn changes the consequence set → renewed decision
    assert.equal(guard.request(captureStop({ ...withDraft(), turn: { phase: "running", turnToken: 7 } })).kind, "renewed");
    assert.equal(guard.pending("chat")?.turn.kind, "present");
  });

  it("treats equal request identities in any order as the same consequence set", () => {
    const guard = createStopGuard();
    const first = captureStop({ ...withDraft(), requests: ["r2", "r1"], queue: ["q2", "q1"] });
    const second = captureStop({ ...withDraft(), requests: ["r1", "r2"], queue: ["q1", "q2"] });
    assert.equal(guard.request(first).kind, "confirmation");
    assert.equal(guard.request(second).kind, "duplicate");
  });

  it("renews on changed request, queue, turn or process generation", () => {
    const guard = createStopGuard();
    guard.request(captureStop(withDraft()));
    assert.equal(guard.request(captureStop({ ...withDraft(), requests: ["r1"] })).kind, "renewed");
    assert.equal(guard.request(captureStop({ ...withDraft(), queue: ["q1"] })).kind, "renewed");
    assert.equal(guard.request(captureStop({ ...withDraft(), turn: { phase: "waiting", turnToken: 2 } })).kind, "renewed");
    assert.equal(guard.request(captureStop({ ...withDraft(), generation: 4 })).kind, "renewed");
  });

  it("confirms only the exact live consequences; stale or changed confirms have no destructive verdict", () => {
    const guard = createStopGuard();
    assert.equal(guard.confirm(captureStop(withDraft())).kind, "stale"); // never requested
    guard.request(captureStop(withDraft()));
    const changed = guard.confirm(captureStop({ ...withDraft(), turn: { phase: "running", turnToken: 9 } }));
    assert.equal(changed.kind, "renewed");
    assert.equal(guard.pending("chat")?.turn.kind, "present");
    assert.equal(guard.confirm(captureStop({ ...withDraft(), turn: { phase: "running", turnToken: 9 } })).kind, "confirmed");
  });

  it("keeps closing authoritative until settlement and lets cancel withdraw a pending decision", () => {
    const guard = createStopGuard();
    guard.request(captureStop(withDraft()));
    assert.equal(guard.cancel("chat"), true);
    assert.equal(guard.pending("chat"), undefined);
    guard.request(captureStop(withDraft()));
    guard.beginClosing("chat");
    assert.equal(guard.request(captureStop(withDraft())).kind, "closing");
    assert.equal(guard.confirm(captureStop(withDraft())).kind, "closing");
    guard.settle("chat");
    assert.equal(guard.request(captureStop(withDraft())).kind, "confirmation");
  });

  it("classifies establishing, auth, pending and cancelling states without exposing draft contents", () => {
    const capture = captureStop({
      chatId: "chat",
      generation: 1,
      lifecycle: "auth-required",
      turn: { phase: "cancelRequested", turnToken: 4 },
      requests: ["r1"],
      queue: [],
      draft: { kind: "present", text: "TOP SECRET draft" },
    });
    assert.equal(capture.lifecycle, "auth");
    assert.deepEqual(capture.turn, { kind: "present", phase: "cancelling", turnToken: 4 });
    assert.equal(capture.draft, "present");
    assert.ok(!JSON.stringify(capture).includes("TOP SECRET"));
    assert.equal(captureStop({ ...idle, lifecycle: "connecting" }).lifecycle, "establishing");
    assert.equal(captureStop({ ...idle, lifecycle: "crashed" }).lifecycle, "crashed");
  });

  it("numbers pending questions: duplicates share the number and every renewal allocates a new one", () => {
    const guard = createStopGuard();
    const number = (verdict: ReturnType<typeof guard.request>): number | undefined =>
      "question" in verdict ? verdict.question : undefined;
    const first = guard.request(captureStop(withDraft()));
    assert.equal(first.kind, "confirmation");
    assert.equal(number(first), 1);
    assert.equal(guard.pendingQuestion("chat"), 1);

    const duplicate = guard.request(captureStop(withDraft()));
    assert.equal(duplicate.kind, "duplicate");
    assert.equal(number(duplicate), 1, "a duplicate keeps the pending question's number");

    const requested = guard.request(captureStop({ ...withDraft(), queue: ["q-1"] }));
    assert.equal(requested.kind, "renewed");
    assert.equal(number(requested), 2, "a new pending capture in request gets a new number");
    assert.equal(guard.pendingQuestion("chat"), 2);

    const confirmed = guard.confirm(captureStop(withDraft()));
    assert.equal(confirmed.kind, "renewed");
    assert.equal(number(confirmed), 3, "a new pending capture in confirm gets a new number");
    assert.equal(guard.pendingQuestion("chat"), 3);

    const duplicateAgain = guard.request(captureStop(withDraft()));
    assert.equal(duplicateAgain.kind, "duplicate");
    assert.equal(number(duplicateAgain), 3);

    assert.equal(guard.confirm(captureStop(withDraft())).kind, "confirmed");
    assert.equal(guard.pendingQuestion("chat"), undefined);

    const afterCancel = guard.request(captureStop(withDraft()));
    assert.equal(afterCancel.kind, "confirmation");
    assert.equal(number(afterCancel), 4, "numbers are never reused after a settled question");
    guard.cancel("chat");
    assert.equal(guard.pendingQuestion("chat"), undefined);
  });

  it("takes the no-work path and clears the pending decision", () => {
    const guard = createStopGuard();
    assert.equal(guard.request(captureStop(withDraft())).kind, "confirmation");
    assert.equal(guard.request(captureStop(idle)).kind, "safe");
    assert.equal(guard.pending("chat"), undefined);
  });

  it("captures only waiting queue ids as stop consequences, never the handoff row", () => {
    let n = 0;
    const queue = createPromptQueue(() => `q-${++n}`);
    queue.enqueue({ text: "handoff" });
    const waiting = queue.enqueue({ text: "waiting" });
    const head = queue.shift()!;
    const chat = {
      state: () => ({ background: [], lifecycle: { phase: "ready" }, turn: { phase: "idle" } }),
      turnIdentity: () => ({ status: "absent" as const }),
      connectionIdentity: () => undefined,
      pendingInteractions: () => [],
      queuedProjection: () => queue.projection(head, "sent"),
    } as unknown as Parameters<typeof captureChatStop>[1];
    const capture = captureChatStop("chat", chat, { kind: "absent" });
    assert.deepEqual(capture.queue, [waiting.id], "the handoff row id is not a queue consequence");
    queue.clear();
    const handoffOnly = captureChatStop("chat", chat, { kind: "absent" });
    assert.deepEqual(handoffOnly.queue, [], "a handoff row alone is no queued work");
  });

  it("captures queued and next row ids in the stop fingerprint separately", () => {
    let n = 0;
    const queue = createPromptQueue(() => `q-${++n}`);
    const queued = queue.enqueue({ text: "queued" });
    const next = queue.enqueueNext({ text: "next" });
    const chat = {
      state: () => ({ background: [], lifecycle: { phase: "ready" }, turn: { phase: "idle" } }),
      turnIdentity: () => ({ status: "absent" as const }),
      connectionIdentity: () => undefined,
      pendingInteractions: () => [],
      queuedProjection: () => queue.projection(),
    } as unknown as Parameters<typeof captureChatStop>[1];
    const capture = captureChatStop("chat", chat, { kind: "absent" });
    assert.deepEqual(capture.queue, [queued.id]);
    assert.deepEqual(capture.queueNext, [next.id]);

    const guard = createStopGuard();
    assert.equal(guard.request(capture).kind, "confirmation", "a next row alone is a stop consequence");
    assert.equal(guard.request(capture).kind, "duplicate");
    queue.remove(next.id);
    assert.equal(guard.request(captureChatStop("chat", chat, { kind: "absent" })).kind, "renewed",
      "changing next row identities renews the decision");
  });

  it("a subagent's pending request alone asks before closing, and settling it renews the question", () => {
    let cards: unknown[] = [{ interactionId: "child-ask", child: { childId: "k" } }];
    const chat = {
      state: () => ({ background: [], lifecycle: { phase: "ready" }, turn: { phase: "idle" } }),
      turnIdentity: () => ({ status: "absent" as const }),
      connectionIdentity: () => undefined,
      pendingInteractions: () => cards,
      queuedProjection: () => createPromptQueue(() => "q").projection(),
    } as unknown as Parameters<typeof captureChatStop>[1];
    const live = () => captureChatStop("chat", chat, { kind: "absent" });
    const guard = createStopGuard();
    assert.equal(guard.request(live()).kind, "confirmation");
    assert.deepEqual(live().requests, ["child-ask"]);
    cards = [];
    assert.equal(guard.confirm(live()).kind, "renewed", "the same as a settled root request");
    assert.equal(guard.confirm(live()).kind, "confirmed");
  });
});
