// 48-18 (TAB-03/TAB-05): the deterministic app Duplicate on a real channel —
// one-use, source-bound tickets, copy-then-diverge, and nothing submitted.
// Runs an in-memory SDK pair: no child processes, nothing can hold mocha open.

import assert from "node:assert/strict";
import { settleTicks } from "./support/ticks.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import type { ServerFrame } from "../src/wire/standaloneFrames.js";
import type { View } from "./support/openView.js";
import { formCard, startInMemoryChannel, type ElicitationCard, type InMemoryChannel } from "./support/inMemoryChannel.js";
import { catalogEntry } from "./support/agentFixtures.js";

const ENTRY = catalogEntry("clone");
const CLIENT_PROFILE = {
  clientInfo: { name: "acp-clone-test", version: "0.0.0-test" },
  clientCapabilities: { elicitation: { form: {}, url: {} } },
};


type Fixture = InMemoryChannel;

async function fixture(options: { cloneTicketTtlMs?: number } = {}): Promise<Fixture> {
  return startInMemoryChannel({
    runtimeId: "clone-runtime",
    entry: ENTRY,
    clientName: "clone-test",
    clientProfile: CLIENT_PROFILE,
    ...(options.cloneTicketTtlMs === undefined ? {} : { cloneTicketTtlMs: options.cloneTicketTtlMs }),
    prompt: async (params, agent, counts) => {
      counts.prompts.push(params);
      const text = params.prompt
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join(" ");
      if (text.includes("form")) {
        await agent.elicitationCreate({
          sessionId: params.sessionId,
          mode: "form",
          message: "Pick",
          requestedSchema: {
            type: "object",
            properties: { note: { type: "string", title: "Note" } },
            required: ["note"],
          },
        }).catch(() => {});
      }
      return { stopReason: "end_turn" as const };
    },
  });
}

type FrameOf<T extends ServerFrame["t"]> = Extract<ServerFrame, { t: T }>;

function last<T extends ServerFrame["t"]>(view: View, t: T): FrameOf<T> | undefined {
  return view.messages.filter((m): m is FrameOf<T> => m.t === t).at(-1);
}
function all<T extends ServerFrame["t"]>(view: View, t: T): FrameOf<T>[] {
  return view.messages.filter((m): m is FrameOf<T> => m.t === t);
}
function showChats(view: View): Extract<ServerFrame, { t: "view"; view: "show-chat" }>[] {
  return view.messages.filter((m): m is Extract<ServerFrame, { t: "view"; view: "show-chat" }> => m.t === "view" && m.view === "show-chat");
}
function lastShowChat(view: View): Extract<ServerFrame, { t: "view"; view: "show-chat" }> | undefined {
  return showChats(view).at(-1);
}

async function startProject(fx: Fixture): Promise<{ projectId: string; runtime: ProjectRuntime }> {
  return fx.startProject();
}

async function startChat(fx: Fixture, projectId: string): Promise<string> {
  return fx.startChat(projectId);
}

async function sendPrompt(fx: Fixture, projectId: string, chatId: string, text: string): Promise<void> {
  return fx.sendPrompt(projectId, chatId, text);
}

/** A presenting tab whose view shows the named chat. */
async function present(fx: Fixture, projectId: string): Promise<View> {
  return fx.present(projectId, 10);
}

/** Put the source tab in the full copy-set state: draft, viewport, partial form. */
async function seedCopySet(fx: Fixture, a: View, projectId: string, chatId: string): Promise<ElicitationCard> {
  a.send({ command: "chat/draft", projectId, chatId, text: "dup-draft" });
  a.send({ command: "chat/anchor", projectId, chatId, anchorItemId: "item-5", pinned: false });
  await settleTicks(6);
  await sendPrompt(fx, projectId, chatId, "form please");
  const card = formCard(a);
  assert.ok(card, "the pending root form card was presented");
  a.send({ command: "chat/partial-form", projectId, chatId, interactionId: card!.interactionId, values: { note: "typing" } });
  await settleTicks(6);
  return card!;
}

async function mintTicket(a: View, projectId: string): Promise<FrameOf<"tab/clone-ticket">> {
  const before = all(a, "tab/clone-ticket").length;
  a.send({ command: "tab/duplicate", projectId });
  await settleTicks(8);
  const minted = all(a, "tab/clone-ticket").at(-1);
  assert.equal(all(a, "tab/clone-ticket").length, before + 1, "exactly one ticket per duplicate");
  assert.ok(minted, "the source received its ticket");
  return minted!;
}

describe("clone channel: the copy set crosses exactly once", function () {
  this.timeout(15_000);

  it("mints one ticket, clones draft/viewport/partial values and submits nothing", async () => {
    const fx = await fixture();
    try {
      const { projectId } = await startProject(fx);
      const chatId = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      const card = await seedCopySet(fx, a, projectId, chatId);
      const spawnBefore = fx.counts.spawn;
      const promptsBefore = fx.counts.prompts.length;
      assert.equal(spawnBefore, 1, "one launch before duplication");

      const minted = await mintTicket(a, projectId);
      assert.equal(typeof minted.ticket, "string");
      assert.ok(minted.expiresAt > 0);

      const c = await fx.openView();
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settleTicks(14);

      const cloned = last(c, "tab/cloned");
      assert.ok(cloned, "the clone is bound explicitly");
      assert.equal(cloned!.projectId, projectId);
      assert.equal(typeof cloned!.canonicalDir, "string");

      const shown = lastShowChat(c);
      assert.ok(shown, "the clone presents the copied chat");
      assert.equal(shown!.chatId, chatId);
      assert.equal(shown!.draft, "dup-draft");
      assert.equal(shown!.anchorItemId, "item-5");
      assert.equal(shown!.pinned, false);

      const interactions = last(c, "interactions");
      assert.deepEqual(interactions!.partialForms, { [card.interactionId]: { note: "typing" } });
      const snapshot = last(c, "snapshot");
      assert.equal(snapshot!.firstUnseenItemId, null, "the clone carries no first-unseen state");

      assert.equal(all(a, "tab/clone-result").filter(m => m.outcome === "cloned").length, 1, "the source is told exactly once");
      assert.equal(fx.counts.spawn, spawnBefore, "duplication spawned nothing");
      assert.equal(fx.counts.prompts.length, promptsBefore, "duplication submitted nothing");

      a.send({ command: "webview/ready", projectId, restoreChatId: chatId });
      await settleTicks(12);
      assert.equal(lastShowChat(a)!.draft, "dup-draft", "the source's own draft is unchanged");
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });

  it("diverges after the copy: drafts, selections and settlements stay per tab", async () => {
    const fx = await fixture();
    try {
      const { projectId } = await startProject(fx);
      const chat1 = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      const card = await seedCopySet(fx, a, projectId, chat1);
      const chat2 = await startChat(fx, projectId);
      await settleTicks(10);

      const minted = await mintTicket(a, projectId);
      const c = await fx.openView();
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settleTicks(14);
      assert.equal(lastShowChat(c)!.chatId, chat1);

      // C edits its own draft and switches roots; A is untouched.
      c.send({ command: "chat/draft", projectId, chatId: chat1, text: "c-draft" });
      c.send({ command: "overview/activate", projectId, chatId: chat2 });
      await settleTicks(10);
      assert.equal(lastShowChat(c)!.chatId, chat2);
      assert.equal(showChats(a).filter(m => m.chatId === chat2).length, 0, "A never follows C's switch");

      // A types; C's own draft is unchanged when it returns.
      a.send({ command: "chat/draft", projectId, chatId: chat1, text: "a-draft" });
      await settleTicks(6);
      c.send({ command: "overview/activate", projectId, chatId: chat1 });
      await settleTicks(10);
      const backOnChat1 = lastShowChat(c)!;
      assert.equal(backOnChat1.chatId, chat1);
      assert.equal(backOnChat1.draft, "c-draft", "A's typing never reaches C");

      // A settles the form; C's copied partial values are pruned.
      const generation = last(a, "interactions")!.generation;
      a.send({
        command: "chat/elicitation-answer",
        projectId, chatId: chat1,
        requestId: card.requestId,
        generation,
        interactionId: card.interactionId,
        action: "accept",
        content: { note: "from-a" },
      });
      await settleTicks(14);
      assert.equal(last(c, "interactions")!.partialForms?.[card.interactionId], undefined, "a settled card invalidates the copied value");

      // A's own draft survived the whole sequence unchanged.
      a.send({ command: "webview/ready", projectId, restoreChatId: chat1 });
      await settleTicks(12);
      assert.equal(lastShowChat(a)!.draft, "a-draft", "A keeps its own draft");
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });
});

describe("clone channel: refusals and expiry", function () {
  this.timeout(15_000);

  it("refuses a reused, expired, forged or already-bound ticket without a second clone", async () => {
    const fx = await fixture({ cloneTicketTtlMs: 200 });
    try {
      const { projectId } = await startProject(fx);
      const chatId = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      const minted = await mintTicket(a, projectId);

      const c = await fx.openView();
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settleTicks(14);
      assert.ok(last(c, "tab/cloned"));

      // Replay from a fresh connection: the ticket is spent.
      const d = await fx.openView();
      d.send({ command: "tab/clone", ticket: minted.ticket });
      await settleTicks(10);
      assert.deepEqual(last(d, "tab/clone-refused"), { t: "tab/clone-refused", reason: "used" });
      assert.equal(all(d, "tab/cloned").length, 0, "a replay never clones");

      // An unconsumed ticket expires and tells only the source, without its value.
      const second = await mintTicket(a, projectId);
      const expired = await a.waitFor(frame => frame.t === "tab/clone-expired", "the ticket expiry");
      assert.ok(expired, "the source is told the ticket expired");
      assert.equal(Object.hasOwn(expired!, "ticket"), false, "the expiry frame never carries the ticket");
      d.send({ command: "tab/clone", ticket: second.ticket });
      await settleTicks(10);
      assert.equal(last(d, "tab/clone-refused")!.reason, "expired");

      // A forged value can never match a live ticket.
      d.send({ command: "tab/clone", ticket: "forged-not-a-live-ticket" });
      await settleTicks(10);
      assert.equal(last(d, "tab/clone-refused")!.reason, "foreign");

      // A bound connection redeems nothing, whatever the ticket.
      const third = await mintTicket(a, projectId);
      c.send({ command: "tab/clone", ticket: third.ticket });
      await settleTicks(10);
      assert.equal(last(c, "tab/clone-refused")!.reason, "foreign");
      assert.equal(all(c, "tab/cloned").length, 1, "no second bind");
      assert.equal(showChats(c).filter(m => m.chatId !== chatId).length, 0);

      d.close();
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });

  it("binds an empty-source clone at the launcher with no draft or partial values", async () => {
    const fx = await fixture();
    try {
      // A selected the project but never started a conversation.
      const { projectId } = await startProject(fx);
      const a = await present(fx, projectId);
      assert.equal(showChats(a).length, 0, "A is at the launcher");

      const minted = await mintTicket(a, projectId);
      const c = await fx.openView();
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settleTicks(12);

      assert.ok(last(c, "tab/cloned"), "the empty clone still binds the project");
      assert.equal(showChats(c).length, 0, "the launcher is the surface");
      const welcome = last(c, "view")!;
      assert.equal(welcome.view, "welcome");
      assert.equal(Object.hasOwn(welcome, "draft"), false);
      for (const push of all(c, "interactions")) {
        assert.deepEqual(push.partialForms ?? {}, {}, "no partial values ride the launcher clone");
      }
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });

  it("returns a clone of a chat retired between mint and consume to the launcher", async () => {
    const fx = await fixture();
    try {
      const { projectId, runtime } = await startProject(fx);
      const chatId = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      await seedCopySet(fx, a, projectId, chatId);
      const minted = await mintTicket(a, projectId);

      const retirement = await runtime.stoppedChats.retireAgentChats(ENTRY.name, [chatId]);
      assert.deepEqual(retirement.closed, [chatId]);
      await settleTicks(12);

      const c = await fx.openView();
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settleTicks(12);
      assert.ok(last(c, "tab/cloned"), "the ticket still consumes");
      assert.equal(showChats(c).filter(m => m.chatId === chatId).length, 0, "a retired chat is never presented");
      assert.equal(last(c, "view")!.view, "welcome");
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });

  it("refuses a ticket whose source socket closed before the consume", async () => {
    const fx = await fixture();
    try {
      const { projectId } = await startProject(fx);
      const chatId = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      const minted = await mintTicket(a, projectId);
      a.close();
      await settleTicks(12);

      const d = await fx.openView();
      d.send({ command: "tab/clone", ticket: minted.ticket });
      await settleTicks(10);
      assert.equal(last(d, "tab/clone-refused")!.reason, "expired", "a closed source fails closed");
      d.close();
    } finally { await fx.dispose(); }
  });

  it("answers a refused duplicate on the asking connection", async () => {
    const fx = await fixture();
    try {
      await startProject(fx);
      // The project is not open, so the duplicate command is refused.
      const a = await present(fx, "not-an-open-project");
      a.send({ command: "tab/duplicate", projectId: "not-an-open-project" });
      await settleTicks(10);
      assert.equal(all(a, "tab/clone-ticket").length, 0, "a refused duplicate mints nothing");
      assert.deepEqual(last(a, "tab/clone-result"), { t: "tab/clone-result", outcome: "failed" },
        "the source is told, so its Duplicate action does not stay busy");
      a.close();
    } finally { await fx.dispose(); }
  });
});

describe("clone channel: transients and retained work stay tab-private", function () {
  this.timeout(15_000);

  it("delivers a pending stop decision only to the tab that asked", async () => {
    const fx = await fixture();
    try {
      const { projectId } = await startProject(fx);
      const chatId = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      await seedCopySet(fx, a, projectId, chatId);
      const minted = await mintTicket(a, projectId);
      const c = await fx.openView();
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settleTicks(14);
      assert.equal(lastShowChat(c)!.chatId, chatId);

      a.send({ command: "chat/stop", projectId, chatId });
      await settleTicks(12);
      assert.ok(last(a, "stop/decision"), "the asking tab owns the decision");
      assert.equal(all(c, "stop/decision").length, 0, "the clone never inherits the decision");
      a.send({ command: "chat/close-keep", projectId, chatId });
      await settleTicks(8);
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });

  it("never lets a clone recover or discard the source's retained record", async () => {
    const fx = await fixture();
    try {
      const { projectId } = await startProject(fx);
      const chat1 = await startChat(fx, projectId);
      const a = await present(fx, projectId);
      await seedCopySet(fx, a, projectId, chat1);
      const chat2 = await startChat(fx, projectId);
      await settleTicks(10);

      // A retains its stopped-work record privately.
      const generation = last(a, "interactions")!.generation;
      const card = formCard(a)!;
      a.send({
        command: "chat/elicitation-answer",
        projectId, chatId: chat1,
        requestId: card.requestId, generation,
        interactionId: card.interactionId,
        action: "decline",
      });
      await settleTicks(10);
      a.send({ command: "chat/stop", projectId, chatId: chat1 });
      await settleTicks(10);
      a.send({ command: "chat/close-stop", projectId, chatId: chat1 });
      await settleTicks(14);
      const stopped = last(a, "stop/stopped");
      assert.ok(stopped, "A retired the conversation");
      const recordId = stopped!.recordId;
      assert.equal(typeof recordId, "string");

      // The clone comes from A's successor selection.
      a.send({ command: "overview/activate", projectId, chatId: chat2 });
      await settleTicks(8);
      const minted = await mintTicket(a, projectId);
      const c = await fx.openView();
      c.send({ command: "tab/clone", ticket: minted.ticket });
      await settleTicks(14);

      c.send({ command: "stop/recover", projectId, recordId });
      c.send({ command: "stop/discard", projectId, recordId });
      await settleTicks(10);
      assert.equal(all(c, "stop/recovered").length, 0, "a clone can never recover the record");
      assert.equal(all(c, "stop/discarded").length, 0, "a clone can never discard the record");

      a.send({ command: "stop/recover", projectId, recordId });
      await settleTicks(10);
      assert.equal(last(a, "stop/recovered")!.recordId, recordId, "the owner still owns it");
      c.close();
      a.close();
    } finally { await fx.dispose(); }
  });
});
