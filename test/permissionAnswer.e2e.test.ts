// 05-01 tracer: the agent→host elicitation/permission request path driven
// end-to-end through the real panel controller, real aggregates, and mock
// agents (panelHostHarness). Task 1 covers elicitation advertisement +
// elicitation/create; Task 2 adds the answer intents.

import assert from "node:assert";
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  PromptResponse,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk/unstable";
import {
  flushTwice,
  loadHostPanel,
  startChat,
} from "./support/panelHostHarness.js";
import type { MockAgent } from "./mocks/agent.js";
import { waitFor } from "./support/waitFor.js";

type TurnPost = { t?: string; phase?: string } | undefined;
const turnPhases = (posts: Record<string, unknown>[]): string[] =>
  posts
    .filter((p) => p.t === "turn")
    .map((p) => (p as TurnPost)?.phase ?? "");

/** Scripted agent: the next prompt fires one elicitation/create and settles
 * the prompt turn from the elicitation outcome (or the malformed-params error). */
function elicitOnPrompt(params: unknown) {
  const answers: CreateElicitationResponse[] = [];
  const errors: string[] = [];
  const overrides = (getMock: () => MockAgent) => ({
    prompt: () =>
      new Promise<PromptResponse>((resolve) => {
        getMock()
          .elicitationCreate(params as CreateElicitationRequest)
          .then((answer) => {
            answers.push(answer);
            resolve({ stopReason: answer.action === "cancel" ? "cancelled" : "end_turn" });
          })
          .catch((error) => {
            errors.push(String(error));
            resolve({ stopReason: "end_turn" });
          });
      }),
  });
  return { overrides, answers, errors };
}

describe("elicitation create", () => {
  it("tracks a session-scoped form elicitation: turn enters waiting, $/cancel_request path settles {action:'cancel'} exactly once", async () => {
    const script = elicitOnPrompt({
      mode: "form",
      message: "Confirm",
      sessionId: "s1",
      requestedSchema: { type: "object", properties: {} },
    });
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitFor(
      () => turnPhases(h.posts).includes("waiting"),
      "turn to enter waiting",
    );
    const captured = h.registry.get(chatId)!.chat.turnIdentity();
    if (captured.status !== "active") throw new Error("no live captured turn");
    await h.receive({ command: "chat/cancel-turn", chatId, generation: captured.generation, turnToken: captured.turnToken });
    await waitFor(() => script.answers.length === 1, "elicitation answer");
    assert.deepStrictEqual(script.answers[0], { action: "cancel" });
    await flushTwice();
    assert.strictEqual(script.answers.length, 1, "answer settles exactly once");
    await waitFor(
      () => turnPhases(h.posts).includes("idle"),
      "turn to settle after cancel",
    );
  });

  it("routes a request-scoped elicitation (no sessionId) by connection ownership, not session routing", async () => {
    const script = elicitOnPrompt({
      mode: "url",
      message: "Open the docs",
      requestId: "auth-flow-1",
      elicitationId: "e1",
      url: "https://example.com/docs",
    });
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitFor(
      () => turnPhases(h.posts).includes("waiting"),
      "request-scoped elicitation to be tracked (not dropped)",
    );
    const captured = h.registry.get(chatId)!.chat.turnIdentity();
    if (captured.status !== "active") throw new Error("no live captured turn");
    await h.receive({ command: "chat/cancel-turn", chatId, generation: captured.generation, turnToken: captured.turnToken });
    await waitFor(() => script.answers.length === 1, "elicitation answer");
    assert.deepStrictEqual(script.answers[0], { action: "cancel" });
  });

  it("rejects malformed params (missing mode) with a JSON-RPC error and never tracks them", async () => {
    const script = elicitOnPrompt({ message: "no mode" });
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitFor(() => script.errors.length === 1, "malformed params rejection");
    assert.match(script.errors[0], /Invalid params|-32602|malformed/i);
    await waitFor(
      () => turnPhases(h.posts).includes("idle"),
      "turn settles without a tracked request",
    );
    assert.ok(
      !turnPhases(h.posts).includes("waiting"),
      "malformed elicitation never drives waiting state",
    );
    assert.deepStrictEqual(script.answers, []);
  });

  it("does not crash on a custom mode string (fallback visuals are 05-03)", async () => {
    const script = elicitOnPrompt({ mode: "_custom", message: "Custom?" });
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    // The SDK wire layer may itself reject non-spec mode strings; either way
    // the host must settle cleanly — no crash, no stuck waiting turn.
    await waitFor(
      () => script.answers.length + script.errors.length === 1,
      "custom-mode elicitation to settle",
    );
    await waitFor(
      () => turnPhases(h.posts).includes("idle"),
      "turn to settle",
    );
  });
});

// --- Task 2: answer intents end-to-end (05-01) ------------------------------

type InteractionCard = {
  kind?: string;
  interactionId?: string;
  options?: { optionId: string }[];
};

function lastInteractions(h: ReturnType<typeof loadHostPanel>): InteractionCard[] {
  const posts = h.posts.filter((p) => p.t === "interactions");
  const last = posts[posts.length - 1] as { interactions?: InteractionCard[] } | undefined;
  return last?.interactions ?? [];
}

const PERMISSION_OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" as const },
  { optionId: "reject", name: "Reject", kind: "reject_once" as const },
];

/** Scripted agent: the next prompt fires one session/request_permission. */
function permitOnPrompt() {
  const answers: RequestPermissionResponse[] = [];
  const overrides = (getMock: () => MockAgent) => ({
    prompt: () =>
      new Promise<PromptResponse>((resolve) => {
        getMock()
          .requestPermission({
            sessionId: "s1",
            toolCall: { toolCallId: "t1", title: "Delete file", kind: "execute", status: "pending" },
            options: PERMISSION_OPTIONS,
          })
          .then((answer) => {
            answers.push(answer);
            resolve({ stopReason: "end_turn" });
          })
          .catch(() => resolve({ stopReason: "end_turn" }));
      }),
  });
  return { overrides, answers };
}

async function pendingCard(
  h: ReturnType<typeof loadHostPanel>,
  kind: string,
): Promise<InteractionCard> {
  await waitFor(() => lastInteractions(h).some((c) => c.kind === kind), `${kind} card push`);
  return lastInteractions(h).find((c) => c.kind === kind)!;
}

const rejections = (h: ReturnType<typeof loadHostPanel>): string[] =>
  h.log.filter((l) => l.includes("rejected webview intent"));

describe("permission answer", () => {
  it("delivers {outcome:{outcome:'selected', optionId}} to the agent exactly once per request", async () => {
    const script = permitOnPrompt();
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    const card = await pendingCard(h, "permission");
    assert.ok(Array.isArray(card.options), "card carries host-captured options");
    assert.deepStrictEqual(
      (card.options ?? []).map((o) => o.optionId),
      ["allow", "reject"],
    );
    await h.receive({
      command: "chat/permission-answer",
      chatId,
      interactionId: card.interactionId!,
      optionId: "allow",
    });
    await waitFor(() => script.answers.length === 1, "permission answer");
    assert.deepStrictEqual(script.answers[0], { outcome: { outcome: "selected", optionId: "allow" } });
    await flushTwice();
    assert.strictEqual(script.answers.length, 1, "answer delivered exactly once");
    assert.strictEqual(lastInteractions(h).length, 0, "card cleared after the answer");
  });

  it("rejects forged optionIds, foreign chatIds, and answers for non-pending requests at the contract gate", async () => {
    const script = permitOnPrompt();
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    const card = await pendingCard(h, "permission");
    const before = rejections(h).length;

    await h.receive({ command: "chat/permission-answer", chatId, interactionId: card.interactionId!, optionId: "forge" });
    await h.receive({ command: "chat/permission-answer", chatId: "chat-forged", interactionId: card.interactionId!, optionId: "allow" });
    await h.receive({ command: "chat/permission-answer", chatId, interactionId: "interaction-forged", optionId: "allow" });
    await flushTwice();
    assert.strictEqual(script.answers.length, 0, "forged intents never reach the tracker");
    assert.strictEqual(rejections(h).length - before, 3, "each forgery rejected and logged");

    // settle once, then a replayed answer for the same request is rejected
    await h.receive({ command: "chat/permission-answer", chatId, interactionId: card.interactionId!, optionId: "reject" });
    await waitFor(() => script.answers.length === 1, "legitimate answer");
    await h.receive({ command: "chat/permission-answer", chatId, interactionId: card.interactionId!, optionId: "allow" });
    await flushTwice();
    assert.strictEqual(script.answers.length, 1, "no second RPC for a settled request");
    assert.ok(rejections(h).length - before >= 4, "settled-request answer rejected");
  });

  it("settles {outcome:{outcome:'cancelled'}} on turn cancellation and rejects answers after dismissal", async () => {
    const script = permitOnPrompt();
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    const card = await pendingCard(h, "permission");
    const captured = h.registry.get(chatId)!.chat.turnIdentity();
    if (captured.status !== "active") throw new Error("no live captured turn");
    await h.receive({ command: "chat/cancel-turn", chatId, generation: captured.generation, turnToken: captured.turnToken });
    await waitFor(() => script.answers.length === 1, "cancellation settlement");
    assert.deepStrictEqual(script.answers[0], { outcome: { outcome: "cancelled" } });
    await waitFor(() => lastInteractions(h).length === 0, "card dismissed on cancel");
    const before = rejections(h).length;
    await h.receive({ command: "chat/permission-answer", chatId, interactionId: card.interactionId!, optionId: "allow" });
    await flushTwice();
    assert.strictEqual(script.answers.length, 1, "answer after dismissal is a no-op");
    assert.strictEqual(rejections(h).length - before, 1, "answer after dismissal rejected at the gate");
  });

  it("answers an elicitation via chat/elicitation-answer; content only on accept", async () => {
    const script = elicitOnPrompt({
      mode: "form",
      message: "Name it",
      sessionId: "s1",
      requestedSchema: { type: "object", properties: { name: { type: "string" } } },
    });
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    const card = await pendingCard(h, "elicitation");
    const before = rejections(h).length;
    await h.receive({
      command: "chat/elicitation-answer",
      chatId,
      interactionId: card.interactionId!,
      action: "decline",
      content: { sneaky: "no" },
    });
    await flushTwice();
    assert.strictEqual(script.answers.length, 0, "decline with content rejected at the gate");
    assert.strictEqual(rejections(h).length - before, 1);
    await h.receive({
      command: "chat/elicitation-answer",
      chatId,
      interactionId: card.interactionId!,
      action: "accept",
      content: { name: "release-branch" },
    });
    await waitFor(() => script.answers.length === 1, "elicitation answer");
    assert.deepStrictEqual(script.answers[0], { action: "accept", content: { name: "release-branch" } });
  });
});
