// N-1 unification (user decision 2026-12-11, docs/CHAT-COMMANDS-DRIFT.md "Resolved"):
// the VS Code panel runs the same domain code as the server for five commands.
// These tests drive the REAL compiled panel on the panelHostHarness and pin the
// panel's wiring of the shared functions (src/application/chatCommands.ts).

import assert from "node:assert/strict";
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk/unstable";
import { flushTwice, loadHostPanel, startChat, waitFor } from "./support/panelHostHarness.js";

type QueuedPost = { t: string; chatId: string; count: number; items: { id: string; preview: string; truncated: boolean }[] };
const queuedPosts = (h: ReturnType<typeof loadHostPanel>): QueuedPost[] =>
  h.posts.filter((p) => p.t === "queued-prompts") as unknown as QueuedPost[];

const lastPost = (h: ReturnType<typeof loadHostPanel>, pred: (p: Record<string, unknown>) => boolean): Record<string, unknown> | undefined =>
  [...h.posts].reverse().find(pred);

describe("panel chat commands unified on server behaviour (N-1, user decision 2026-12-11)", () => {
  const harnesses: ReturnType<typeof loadHostPanel>[] = [];
  afterEach(async () => {
    await Promise.all(harnesses.splice(0).flatMap((h) => h.registry.all().map((e) => e.chat.dispose())));
  });
  const load: typeof loadHostPanel = (...args) => {
    const h = loadHostPanel(...args);
    harnesses.push(h);
    return h;
  };

  // --- chat/queue-remove: the aggregate refuses a foreign id, the panel logs it ------------

  describe("chat/queue-remove", () => {
    async function busyWithTwoQueued(h: ReturnType<typeof loadHostPanel>): Promise<{ chatId: string; ids: string[] }> {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "turn one" });
      await waitFor(() => h.toolsFor(chatId).mock.received.prompt[0]);
      await h.receive({ command: "chat/send", chatId, text: "first queued" });
      await h.receive({ command: "chat/send", chatId, text: "second queued" });
      return { chatId, ids: queuedPosts(h).at(-1)!.items.map((i) => i.id) };
    }

    it("a foreign id is refused by removeQueued and logged with the panel prefix; the queue is untouched", async () => {
      const h = load(() => ({ prompt: () => new Promise(() => {}) }));
      const { chatId } = await busyWithTwoQueued(h);
      const pushes = queuedPosts(h).length;
      await h.receive({ command: "chat/queue-remove", chatId, id: "q-forged" });
      assert.ok(h.log.includes("panel: chat/queue-remove for an unknown queued id"));
      assert.equal(queuedPosts(h).length, pushes, "no queued-prompts push for a refused remove");
      assert.equal(h.registry.get(chatId)!.chat.queuedProjection().count, 2);
    });

    it("a queued id is removed and nothing is logged", async () => {
      const h = load(() => ({ prompt: () => new Promise(() => {}) }));
      const { chatId, ids } = await busyWithTwoQueued(h);
      await h.receive({ command: "chat/queue-remove", chatId, id: ids[0]! });
      assert.equal(queuedPosts(h).at(-1)!.count, 1);
      assert.equal(h.log.some((l) => l.includes("chat/queue-remove for an unknown queued id")), false);
    });
  });

  // --- chat/queue-clear: only when a row still waits -----------------------------------------

  describe("chat/queue-clear", () => {
    it("with nothing waiting it does not fire the queue notify", async () => {
      const h = load(() => ({ prompt: () => new Promise(() => {}) }));
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "turn one" });
      await waitFor(() => h.toolsFor(chatId).mock.received.prompt[0]);
      assert.equal(h.registry.get(chatId)!.chat.queuedProjection().count, 0);
      const pushes = queuedPosts(h).length;
      await h.receive({ command: "chat/queue-clear", chatId });
      await flushTwice();
      assert.equal(queuedPosts(h).length, pushes, "an empty clear posts no queued-prompts frame");
    });

    it("with a row still waiting it clears and pushes count 0", async () => {
      const h = load(() => ({ prompt: () => new Promise(() => {}) }));
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "turn one" });
      await waitFor(() => h.toolsFor(chatId).mock.received.prompt[0]);
      await h.receive({ command: "chat/send", chatId, text: "waits" });
      assert.equal(queuedPosts(h).at(-1)!.count, 1);
      await h.receive({ command: "chat/queue-clear", chatId });
      assert.equal(queuedPosts(h).at(-1)!.count, 0);
      assert.equal(h.registry.get(chatId)!.chat.queuedProjection().count, 0);
    });
  });

  // --- chat/queue-show: connection-scoped full-text answer --------------------------------

  describe("chat/queue-show", () => {
    it("returns present exact full text for a queued id and never pushes queue state", async () => {
      const h = load(() => ({ prompt: () => new Promise(() => {}) }));
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "turn one" });
      await waitFor(() => h.toolsFor(chatId).mock.received.prompt[0]);
      const full = `${"L".repeat(280)}TAIL-UNIQUE`;
      await h.receive({ command: "chat/send", chatId, text: full });
      const item = queuedPosts(h).at(-1)!.items[0]!;
      assert.equal(item.preview.length, 280);
      assert.equal((item as { truncated?: boolean }).truncated, true);
      const pushes = queuedPosts(h).length;
      await h.receive({ command: "chat/queue-show", chatId, id: item.id });
      const answer = lastPost(h, (p) => p.t === "queued-prompt-text");
      assert.deepEqual(answer, { t: "queued-prompt-text", chatId, id: item.id, status: "present", text: full });
      assert.equal(queuedPosts(h).length, pushes, "queue-show never pushes queued-prompts");
      assert.equal(h.log.some((l) => /unknown chat|unknown queued/.test(l)), false);
    });

    it("answers absent for a forged or unknown id without mutating the queue", async () => {
      const h = load(() => ({ prompt: () => new Promise(() => {}) }));
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "turn one" });
      await waitFor(() => h.toolsFor(chatId).mock.received.prompt[0]);
      await h.receive({ command: "chat/send", chatId, text: "queued" });
      const pushes = queuedPosts(h).length;
      const count = h.registry.get(chatId)!.chat.queuedProjection().count;
      await h.receive({ command: "chat/queue-show", chatId, id: "q-forged" });
      const answer = lastPost(h, (p) => p.t === "queued-prompt-text");
      assert.deepEqual(answer, { t: "queued-prompt-text", chatId, id: "q-forged", status: "absent" });
      assert.equal(queuedPosts(h).length, pushes);
      assert.equal(h.registry.get(chatId)!.chat.queuedProjection().count, count);
    });
  });

  // --- child scope: owner of the displayed scope ---------------------------------------------

  const childPermission = (sessionId: string, toolCallId: string, locations?: { path: string; line?: number }[]): RequestPermissionRequest => ({
    sessionId,
    toolCall: { toolCallId, title: `Run ${toolCallId}`, ...(locations !== undefined ? { locations } : {}) },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" as const },
      { optionId: "deny", name: "Deny", kind: "reject_once" as const },
    ],
  });

  async function displayChild(h: ReturnType<typeof loadHostPanel>, fields: Record<string, unknown> = {}): Promise<{ chatId: string; childId: string }> {
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", ...fields });
    const childId = await waitFor(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    return { chatId, childId };
  }

  // --- chat/permission-answer: filtered by the owner of the displayed scope -------------------

  describe("chat/permission-answer", () => {
    it("a root card answered from the root view settles once through the root owner", async () => {
      const h = load();
      const chatId = await startChat(h);
      const tools = h.toolsFor(chatId);
      await h.receive({ command: "chat/send", chatId, text: "hi" });
      await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
      const answered = tools.mock.requestPermission(childPermission("s1", "root-call"));
      await flushTwice();
      const card = h.registry.get(chatId)!.chat.pendingInteractions()[0]!;
      assert.equal(card.child, undefined, "a root-owned card");
      await h.receive({ command: "chat/permission-answer", chatId, interactionId: card.interactionId, optionId: "allow" });
      assert.deepEqual(await answered, { outcome: { outcome: "selected", optionId: "allow" } });
      assert.equal(h.log.some((l) => l.includes("permission answer ignored")), false);
    });

    it("a child card answered from the child view settles through the displayed child's owner", async () => {
      const h = load();
      const { chatId, childId } = await displayChild(h);
      const answered = h.toolsFor(chatId).mock.requestPermission(childPermission("child-1", "kid-call"));
      const card = await waitFor(() => h.registry.get(chatId)!.chat.pendingInteractions()[0]);
      assert.equal(card.child?.childId, childId, "a child-owned card");
      await h.receive({ command: "chat/permission-answer", chatId, childId, interactionId: card.interactionId, optionId: "deny" });
      assert.deepEqual(await answered, { outcome: { outcome: "selected", optionId: "deny" } });
      assert.equal(h.registry.get(chatId)!.chat.pendingInteractions().length, 0);
    });

    it("a child card is unreachable from the root view: the answer never settles it", async () => {
      const h = load();
      const { chatId, childId } = await displayChild(h);
      const tools = h.toolsFor(chatId);
      void tools.mock.requestPermission(childPermission("child-1", "kid-call"));
      const card = await waitFor(() => h.registry.get(chatId)!.chat.pendingInteractions()[0]);
      h.panel.activateChat(chatId, "overview");
      await flushTwice();
      await h.receive({ command: "chat/permission-answer", chatId, interactionId: card.interactionId, optionId: "allow" });
      await h.receive({ command: "chat/permission-answer", chatId, childId, interactionId: card.interactionId, optionId: "allow" });
      assert.equal(h.registry.get(chatId)!.chat.pendingInteractions().length, 1, "the child card stays pending");
    });
  });

  // --- chat/elicitation-answer: the strict rules on both hosts -----------------------------------

  describe("chat/elicitation-answer", () => {
    const schema = (extra: Record<string, unknown> = {}) => ({
      mode: "form" as const,
      message: "ask",
      requestedSchema: { required: ["name"], properties: { name: { type: "string" } }, ...extra },
    });

    it("an accept rebuilds the re-validated values from primitives and settles", async () => {
      const h = load(() => ({}));
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "ready" });
      const answers: unknown[] = [];
      const pending = h.toolsFor(chatId).mock
        .elicitationCreate({ requestId: "r", elicitationId: "e", sessionId: "s1", ...schema() } as never)
        .then((a) => answers.push(a));
      await flushTwice();
      const card = h.registry.get(chatId)!.chat.pendingInteractions()[0]!;
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: card.interactionId, action: "accept", content: { name: "ada", rogue: "dropped" } });
      await pending;
      assert.deepEqual(answers, [{ action: "accept", content: { name: "ada" } }]);
    });

    it("an accept for a card with an unsupported required field cancels it and logs why", async () => {
      const h = load(() => ({}));
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "ready" });
      const answers: unknown[] = [];
      const pending = h.toolsFor(chatId).mock
        .elicitationCreate({ requestId: "r", elicitationId: "e", sessionId: "s1", ...schema({ required: ["name", "ghost"] }) } as never)
        .then((a) => answers.push(a));
      await flushTwice();
      const card = h.registry.get(chatId)!.chat.pendingInteractions()[0]!;
      assert.deepEqual((card as { unsupportedRequired?: string[] }).unsupportedRequired, ["ghost"]);
      // The values validate on their own; the unsupported required field alone rejects the answer.
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: card.interactionId, action: "accept", content: { name: "ada" } });
      await pending;
      assert.deepEqual(answers, [{ action: "cancel" }], "never answered with a partial accept");
      assert.ok(h.log.includes("panel: elicitation answer rejected by re-validation (unsupported required fields)"));
      assert.equal(h.registry.get(chatId)!.chat.pendingInteractions().length, 0);
    });

    it("an invalid accept cancels and logs the failing fields", async () => {
      const h = load(() => ({}));
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "ready" });
      const answers: unknown[] = [];
      const pending = h.toolsFor(chatId).mock
        .elicitationCreate({ requestId: "r", elicitationId: "e", sessionId: "s1", ...schema() } as never)
        .then((a) => answers.push(a));
      await flushTwice();
      const card = h.registry.get(chatId)!.chat.pendingInteractions()[0]!;
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: card.interactionId, action: "accept", content: {} });
      await pending;
      assert.deepEqual(answers, [{ action: "cancel" }]);
      assert.ok(h.log.includes("panel: elicitation answer rejected by re-validation (name)"));
    });

    it("a child form answered from the child view settles through the displayed child's owner", async () => {
      const h = load();
      const { chatId, childId } = await displayChild(h);
      const answers: unknown[] = [];
      const pending = h.toolsFor(chatId).mock
        .elicitationCreate({ sessionId: "child-1", ...schema() } as never)
        .then((a) => answers.push(a));
      const card = await waitFor(() => h.registry.get(chatId)!.chat.pendingInteractions()[0]);
      assert.equal(card.child?.childId, childId, "a child-owned card");
      await h.receive({ command: "chat/elicitation-answer", chatId, childId, interactionId: card.interactionId, action: "accept", content: { name: "kid", rogue: "dropped" } });
      await pending;
      assert.deepEqual(answers, [{ action: "accept", content: { name: "kid" } }]);
    });
  });

  // --- tool/open-location: the displayed scope's owner and the child's own directory ----------

  describe("tool/open-location", () => {
    function openingHarness() {
      const opens: Array<{ path: string; line?: number }> = [];
      const h = load(() => ({ prompt: async () => ({ stopReason: "end_turn" }) }), undefined, {
        openLocation: async (path: string, line?: number) => { opens.push({ path, ...(line !== undefined ? { line } : {}) }); },
      });
      return { h, opens };
    }
    const toolCall = (toolCallId: string, path: string) => ({
      sessionUpdate: "tool_call", toolCallId, title: "edit", kind: "edit", locations: [{ path, line: 4 }],
    });

    it("a root tool row resolves against the root cwd", async () => {
      const { h, opens } = openingHarness();
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      h.toolsFor(chatId).deliver({ sessionId: "s1", update: toolCall("root-call", "rel/root.txt") });
      await flushTwice();
      await h.receive({ command: "tool/open-location", chatId, toolCallId: "root-call", locationIndex: 0 });
      assert.deepEqual(opens, [{ path: "/w/rel/root.txt", line: 4 }]);
    });

    it("a child tool row resolves a relative path against the call's receipt-time dir, not the root's", async () => {
      const { h, opens } = openingHarness();
      const { chatId } = await displayChild(h, { cwd: "/kid-one" });
      const tools = h.toolsFor(chatId);
      tools.deliver({ sessionId: "child-1", update: toolCall("early", "notes.txt") });
      await flushTwice();
      // The child later moves; the earlier call keeps the directory it was received in.
      tools.mock.announceSubagent("s1", "child-1", { cwd: "/kid-two" });
      await flushTwice();
      tools.deliver({ sessionId: "child-1", update: toolCall("late", "notes.txt") });
      await flushTwice();
      await h.receive({ command: "tool/open-location", chatId, toolCallId: "early", locationIndex: 0 });
      await h.receive({ command: "tool/open-location", chatId, toolCallId: "late", locationIndex: 0 });
      assert.deepEqual(opens, [{ path: "/kid-one/notes.txt", line: 4 }, { path: "/kid-two/notes.txt", line: 4 }]);
    });

    it("a child permission card location resolves against the child's effective dir", async () => {
      const { h, opens } = openingHarness();
      const { chatId, childId } = await displayChild(h, { cwd: "/kid-one" });
      void h.toolsFor(chatId).mock.requestPermission(childPermission("child-1", "kid-call", [{ path: "card.txt", line: 9 }]));
      const card = await waitFor(() => h.registry.get(chatId)!.chat.pendingInteractions()[0]);
      assert.equal(card.child?.childId, childId);
      await h.receive({ command: "tool/open-location", chatId, interactionId: card.interactionId, index: 0 });
      assert.deepEqual(opens, [{ path: "/kid-one/card.txt", line: 9 }]);
      assert.equal(lastPost(h, (p) => p.t === "open-location-result") , undefined, "no failure notice");
    });

    it("a settled root permission card still opens its stored location (validator + resolver)", async () => {
      const { h, opens } = openingHarness();
      const chatId = await startChat(h);
      const tools = h.toolsFor(chatId);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
      const pending = tools.mock.requestPermission(childPermission("s1", "root-call", [{ path: "settled-root.txt", line: 5 }]));
      await flushTwice();
      const card = await waitFor(() => h.registry.get(chatId)!.chat.pendingInteractions()[0]);
      await h.receive({ command: "chat/permission-answer", chatId, interactionId: card.interactionId, optionId: "allow" });
      await pending;
      await flushTwice();
      const chat = h.registry.get(chatId)!.chat;
      assert.equal(chat.pendingInteractions().length, 0, "the card moved to the settled list");
      assert.equal(chat.answeredPermissions()[0]?.interactionId, card.interactionId);

      await h.receive({ command: "tool/open-location", chatId, interactionId: card.interactionId, index: 0 });
      assert.deepEqual(opens, [{ path: "/w/settled-root.txt", line: 5 }]);
      assert.equal(lastPost(h, (p) => p.t === "open-location-result"), undefined, "no failure notice");

      // Out-of-range settled index and a repeat answer are rejected before any effect.
      await h.receive({ command: "tool/open-location", chatId, interactionId: card.interactionId, index: 1 });
      await h.receive({ command: "chat/permission-answer", chatId, interactionId: card.interactionId, optionId: "allow" });
      assert.equal(opens.length, 1);
      assert.equal(chat.pendingInteractions().length, 0);
    });

    it("a settled child permission card opens against the child's effective dir only in the child view", async () => {
      const { h, opens } = openingHarness();
      const { chatId, childId } = await displayChild(h, { cwd: "/kid-one" });
      const tools = h.toolsFor(chatId);
      const pending = tools.mock.requestPermission(childPermission("child-1", "kid-call", [{ path: "card.txt", line: 9 }]));
      const card = await waitFor(() => h.registry.get(chatId)!.chat.pendingInteractions()[0]);
      await h.receive({ command: "chat/permission-answer", chatId, childId, interactionId: card.interactionId, optionId: "allow" });
      await pending;
      await flushTwice();
      const chat = h.registry.get(chatId)!.chat;
      assert.equal(chat.pendingInteractions().length, 0);
      assert.equal(chat.answeredPermissions()[0]?.child?.childId, childId);

      await h.receive({ command: "tool/open-location", chatId, interactionId: card.interactionId, index: 0 });
      assert.deepEqual(opens, [{ path: "/kid-one/card.txt", line: 9 }]);
      assert.equal(lastPost(h, (p) => p.t === "open-location-result"), undefined, "no failure notice");

      // Back in the root view the settled child card is out of scope and never reaches the opener.
      await h.receive({ command: "child/select", chatId });
      await flushTwice();
      await h.receive({ command: "tool/open-location", chatId, interactionId: card.interactionId, index: 0 });
      await flushTwice();
      assert.equal(opens.length, 1);
    });

    it("a child dir that falls back to the root's dir when the child reports none", async () => {
      const { h, opens } = openingHarness();
      const { chatId } = await displayChild(h);
      const tools = h.toolsFor(chatId);
      tools.deliver({ sessionId: "child-1", update: toolCall("inherit", "inherited.txt") });
      await flushTwice();
      await h.receive({ command: "tool/open-location", chatId, toolCallId: "inherit", locationIndex: 0 });
      assert.equal(opens.length, 1);
      assert.ok(opens[0]!.path.endsWith("/inherited.txt"));
    });
  });

  // --- chat/url-open: the shared card resolver binds the answering scope's owner ---------------

  describe("chat/url-open", () => {
    async function childUrlCard(h: ReturnType<typeof loadHostPanel>) {
      const chatId = await startChat(h);
      const tools = h.toolsFor(chatId);
      await h.receive({ command: "chat/send", chatId, text: "hi" });
      await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
      tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
      const childId = await waitFor(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
      let answer: unknown;
      const pending = tools.mock.elicitationCreate({
        mode: "url",
        sessionId: "child-1",
        message: "Sign in",
        elicitationId: "el-child",
        url: "https://example.com/kid",
      } as never).then((result) => { answer = result; return result; });
      const card = await waitFor(() =>
        h.registry.get(chatId)!.chat.pendingInteractions().find((c) => c.kind === "elicitation" && c.mode === "url"),
      );
      return { chatId, childId, card, pending, answer: () => answer };
    }

    it("a child card is not resolved from the root scope", async () => {
      const opened: string[] = [];
      const h = load(() => ({}), undefined, {
        openExternal: async (url: string) => { opened.push(url); return true; },
      });
      const { chatId, childId, card, answer } = await childUrlCard(h);
      await h.receive({ command: "chat/url-open", chatId, interactionId: card.interactionId });
      // Also from the child view: a root-scoped (childId-less) intent must not answer it there either.
      h.panel.overview.activateChild(chatId, childId);
      await flushTwice();
      await h.receive({ command: "chat/url-open", chatId, interactionId: card.interactionId });
      await flushTwice();
      assert.deepEqual(opened, [], "the opener never ran from the wrong scope");
      assert.equal(
        h.registry.get(chatId)!.chat.pendingInteractions().some((c) => c.interactionId === card.interactionId),
        true,
        "the child card stays pending",
      );
      assert.equal(answer(), undefined, "no accept was sent");
    });

    it("the child scope with its childId resolves and accepts the child card", async () => {
      const opened: string[] = [];
      const h = load(() => ({}), undefined, {
        openExternal: async (url: string) => { opened.push(url); return true; },
      });
      const { chatId, childId, card, pending, answer } = await childUrlCard(h);
      h.panel.overview.activateChild(chatId, childId);
      await flushTwice();
      await h.receive({ command: "chat/url-open", chatId, childId, interactionId: card.interactionId });
      await pending;
      assert.deepEqual(opened, ["https://example.com/kid"]);
      assert.deepEqual(answer(), { action: "accept" });
    });
  });
});
