// Host-panel elicitation re-validation and URL-open e2e through the shared host fixture.
import assert from "node:assert";
import type { CreateElicitationResponse } from "@agentclientprotocol/sdk/unstable";
import {
  disposeHost,
  flushTwice,
  lastInteractionCard,
  lastInteractionsPost,
  startChat,
  type InteractionsPost,
} from "./support/panelHostHarness.js";
import { elicitationHostFixture } from "./support/elicitationHostFixture.js";
import { waitFor } from "./support/waitFor.js";

describe("elicitation form", () => {
  it("host re-validates form answers before responding — forged/bypassed client values never reach the agent", async () => {
    const answers: CreateElicitationResponse[] = [];
    const h = elicitationHostFixture({
      answers,
      elicit: (mock) =>
        mock.elicitationCreate({
          mode: "form",
          sessionId: "s1",
          message: "Branch?",
          requestedSchema: {
            type: "object",
            properties: { branch: { type: "string", pattern: "^\\w+$" } },
            required: ["branch"],
          },
        }),
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => lastInteractionsPost(h)?.interactions.length === 1, "pending form card");
      const card = lastInteractionCard(h)!;
      // forged: violates the pattern
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: card.interactionId, action: "accept", content: { branch: "two words" } });
      // CR-02: rejection settles the tracker with cancel and closes the card —
      // the agent request is never stranded, and the card never freezes.
      await waitFor(() => answers.length === 1, "rejection resolves as cancel");
      assert.deepEqual(answers[0], { action: "cancel" });
      await waitFor(() => lastInteractionsPost(h)?.interactions.length === 0, "card closed after rejection");
      // a later answer for the settled interaction is a no-op (exactly-once)
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: card.interactionId, action: "accept", content: { branch: "main" } });
      await flushTwice();
      assert.equal(answers.length, 1, "settled interaction never resolves twice");
    } finally {
      await disposeHost(h);
    }
  });

  it("host never builds an accept for an unconstructable card — malformed-schema and no-renderable-fields settle cancelled", async () => {
    const answers: CreateElicitationResponse[] = [];
    const h = elicitationHostFixture({
      answers,
      elicit: (mock) =>
        Promise.all([
          mock.elicitationCreate({
            mode: "form",
            sessionId: "s1",
            message: "A",
            requestedSchema: { type: "object", properties: { weird: { type: "mystery" } } },
          }),
          mock.elicitationCreate({
            mode: "form",
            sessionId: "s1",
            message: "B",
            requestedSchema: { type: "object", properties: { weird: { type: "mystery" } } },
          }),
        ]),
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => h.registry.get(chatId)?.chat.pendingInteractions().length === 2, "both cards pending");
      const live = h.registry.get(chatId)!.chat.pendingInteractions().filter(
        (c) => c.kind === "elicitation" && c.mode === "form",
      );
      assert.equal(live.length, 2);
      // The SDK normalizes a non-object schema before the wire, so simulate
      // the malformed-schema state on the live card object (the panel reads
      // the same reference).
      (live[0] as { unconstructable?: string }).unconstructable = "malformed-schema";

      // A forged accept must never become an accept answer.
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: live[0]!.interactionId, action: "accept", content: {} });
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: live[1]!.interactionId, action: "accept", content: {} });
      await waitFor(() => answers.length === 2, "both settle");
      assert.deepEqual(answers, [{ action: "cancel" }, { action: "cancel" }], "cancelled exactly, never accepted");
      await flushTwice();
      assert.equal(answers.length, 2, "settled exactly once each");
    } finally {
      await disposeHost(h);
    }
  });
});

describe("url card", () => {
  it("host e2e: openExternal is called with the parsed http(s) URI; accept resolves only on opener success (D-09)", async () => {
    const opened: string[] = [];
    const answers: CreateElicitationResponse[] = [];
    let openerOk: boolean | Promise<boolean | void> = true;
    const h = elicitationHostFixture({
      answers,
      elicit: (mock) =>
        mock.elicitationCreate({ mode: "url", sessionId: "s1", message: "Sign in", elicitationId: "el-9", url: "https://agent.example.com/auth" }),
      openExternal: async (url: string) => {
        opened.push(url);
        return openerOk;
      },
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => lastInteractionsPost(h)?.interactions.length === 1, "url card pending");
      const card = lastInteractionCard(h)!;
      assert.ok(card.kind === "elicitation", "url card is an elicitation card");
      assert.equal(card.url, "https://agent.example.com/auth", "host captured the URL");

      openerOk = false;
      await h.receive({ command: "chat/url-open", chatId, interactionId: card.interactionId });
      await flushTwice();
      assert.deepEqual(opened, ["https://agent.example.com/auth"], "opener ran");
      assert.equal(answers.length, 0, "accept NOT sent on opener failure");
      const fail = h.posts.find((p) => p.t === "url-open-result");
      assert.ok(fail && fail.ok === false, "failure posted back to the card");

      openerOk = true;
      await h.receive({ command: "chat/url-open", chatId, interactionId: card.interactionId });
      await waitFor(() => answers.length === 1, "accept resolves on opener success");
      assert.deepEqual(answers[0], { action: "accept" });
    } finally {
      await disposeHost(h);
    }
  });

  it("host e2e: a non-http(s) URL never reaches openExternal; the card gets the failure result instead", async () => {
    const opened: string[] = [];
    const answers: CreateElicitationResponse[] = [];
    const h = elicitationHostFixture({
      answers,
      elicit: (mock) =>
        mock.elicitationCreate({ mode: "url", sessionId: "s1", message: "Read this", elicitationId: "el-x", url: "file:///etc/passwd" }),
      openExternal: async (url: string) => { opened.push(url); return true; },
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => lastInteractionsPost(h)?.interactions.length === 1, "card pending");
      const card = lastInteractionCard(h)!;
      assert.ok(card.kind === "elicitation", "url card is an elicitation card");
      assert.equal(card.urlOpenable, false, "host flags the URL unopenable");
      await h.receive({ command: "chat/url-open", chatId, interactionId: card.interactionId });
      await flushTwice();
      assert.deepEqual(opened, [], "openExternal never called for a non-http(s) URL");
      assert.ok(h.posts.some((p) => p.t === "url-open-result" && p.ok === false), "failure result posted");
    } finally {
      await disposeHost(h);
    }
  });
});

describe("elicitation complete", () => {
  it("settles the 'Interaction finished' line on the frozen URL card; unknown and repeated ids are no-ops", async () => {
    const answers: CreateElicitationResponse[] = [];
    const h = elicitationHostFixture({
      answers,
      elicit: (mock) =>
        mock.elicitationCreate({ mode: "url", sessionId: "s1", message: "Sign in", elicitationId: "el-42", url: "https://ok.example.com" }),
      openExternal: async () => true,
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => lastInteractionsPost(h)?.interactions.length === 1, "card pending");
      const card = lastInteractionCard(h)!;
      await h.receive({ command: "chat/url-open", chatId, interactionId: card.interactionId });
      await waitFor(() => answers.length === 1, "accepted");

      const settledOf = (p: InteractionsPost) => p.settledElicitations;
      await waitFor(() => lastInteractionsPost(h)?.settledElicitations?.length === 1, "frozen url record");
      let last = lastInteractionsPost(h)!;
      assert.equal(settledOf(last)![0]!.finished, undefined, "not finished yet");

      const tools = h.toolsFor(chatId);
      tools.mock.completeElicitation("el-42");
      await flushTwice();
      await waitFor(() => lastInteractionsPost(h)?.settledElicitations?.[0]?.finished === true, "finished flag");
      last = lastInteractionsPost(h)!;

      // second + unknown ids: no-ops (no state change, nothing throws)
      const pushesBefore = h.posts.filter((p) => p.t === "interactions").length;
      tools.mock.completeElicitation("el-42");
      tools.mock.completeElicitation("el-unknown");
      await flushTwice();
      assert.equal(h.posts.filter((p) => p.t === "interactions").length, pushesBefore, "unknown/completed ids ignored");
    } finally {
      await disposeHost(h);
    }
  });
});
