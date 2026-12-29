// 8E1 (R-1): launch/consent handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import { createFakeProject, createFakeProjects, startFakeChannel } from "./support/fakeRootChannel.js";
import {
  createLaunchConsentHandlers,
  type ConsentPending,
  type LaunchConsentHandlers,
  type LaunchConsentHandlersCtx,
} from "../src/server/handlers/launchConsent.js";
import type { Log } from "../src/util/log.js";
import { sinkLog } from "./support/recordingLog.js";
import { createWorkQueue } from "./support/workQueue.js";


type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

const ENTRY: CatalogEntry = { name: "agent", agentDefinition: { command: "agent", args: [] } };

function consented(runtime: ProjectRuntime, has: boolean): ProjectRuntime {
  return { ...runtime, consent: { ...runtime.consent, has: () => has } };
}

function fixture(options: {
  entries?: CatalogEntry[];
  hasConsent?: boolean;
  pending?: ConsentPending;
  durable?: boolean;
} = {}): {
  handlers: LaunchConsentHandlers;
  frames: unknown[];
  logs: string[];
  shown: string[];
  events: string[];
  runtime: ProjectRuntime;
  flush(): Promise<void>;
} {
  const frames: unknown[] = [];
  const logs: string[] = [];
  const shown: string[] = [];
  const events: string[] = [];
  const queue = createWorkQueue();
  const runtime = consented(createFakeProject("p1").runtime, options.hasConsent ?? false);
  const ctx: LaunchConsentHandlersCtx = {
    deps: { catalogFor: () => options.entries ?? [ENTRY] },
    send: message => { frames.push(message); },
    log: sinkLog(line => { logs.push(line); }),
    runSafely: queue.runSafely,
    authorizedRuntime: () => runtime,
    coveredChatId: () => "",
    consentPending: () => options.pending,
    consumeConsent: () => { shown.push("answered"); },
    show: next => { shown.push(next.kind); },
    postWelcome: () => { events.push("welcome"); },
    showConsentCard: () => { events.push("card"); },
    startGranted: async () => { events.push("launch"); },
    answerConsent: () => true,
    restoreChatView: () => { events.push("restore"); },
    reconnectChatAfterConsent: () => { events.push("reconnect"); },
    consentIsDurable: async () => {
      events.push("durable");
      return options.durable ?? true;
    },
  };
  return { handlers: createLaunchConsentHandlers(ctx), frames, logs, shown, events, runtime, flush: queue.flush };
}

const WELCOME: Authorized<"welcome/click"> = {
  command: "welcome/click",
  target: { kind: "project", projectId: "p1" },
  intent: { command: "welcome/click", name: "agent" },
};

describe("8E1 launchConsent handlers", () => {
  it("refuses welcome/click for a missing agent definition", async () => {
    const fx = fixture({ entries: [] });
    fx.handlers.handle(WELCOME);
    await fx.flush();
    assert.equal((fx.frames[0] as { t?: unknown }).t, "configuration/missing-agent-definition");
    assert.equal(fx.events.length, 0);
  });

  it("launches a consented agent after the durable write", async () => {
    const fx = fixture({ hasConsent: true });
    fx.handlers.handle(WELCOME);
    await fx.flush();
    assert.deepEqual(fx.events, ["durable", "launch"]);
  });

  it("shows the consent card for a new agent definition", async () => {
    const fx = fixture({ hasConsent: false });
    fx.handlers.handle(WELCOME);
    await fx.flush();
    assert.deepEqual(fx.events, ["card"]);
  });

  it("returns to welcome when consent/accept has no matching pending consent", () => {
    const fx = fixture({ pending: undefined });
    fx.handlers.handle({ command: "consent/accept", target: { kind: "consent", projectId: "p1", chatId: "c1" }, intent: { command: "consent/accept", chatId: "c1" } });
    assert.deepEqual(fx.shown, ["answered", "launcher"]);
    assert.deepEqual(fx.events, ["welcome"]);
    assert.equal(fx.logs.length, 1);
  });

  it("returns to welcome when the pending consent names another project", () => {
    const pending: ConsentPending = {
      chatId: "c1",
      projectId: "p2",
      agentName: "agent",
      agentDefinition: { command: "agent", args: [] },
      purpose: { kind: "launch" },
    };
    const fx = fixture({ pending });
    fx.handlers.handle({ command: "consent/accept", target: { kind: "consent", projectId: "p1", chatId: "c1" }, intent: { command: "consent/accept", chatId: "c1" } });
    assert.deepEqual(fx.shown, ["answered", "launcher"]);
    assert.equal(fx.logs.length, 1);
  });

  it("refuses consent/accept when the definition changed since the card", async () => {
    const pending: ConsentPending = {
      chatId: "c1",
      projectId: "p1",
      agentName: "agent",
      agentDefinition: { command: "agent", args: [] },
      purpose: { kind: "launch" },
    };
    const fx = fixture({
      pending,
      entries: [{ name: "agent", agentDefinition: { command: "agent", args: ["--changed"] } }],
    });
    fx.handlers.handle({ command: "consent/accept", target: { kind: "consent", projectId: "p1", chatId: "c1" }, intent: { command: "consent/accept", chatId: "c1" } });
    await fx.flush();
    assert.equal((fx.frames[0] as { t?: unknown }).t, "notice");
    assert.match((fx.frames[0] as { text: string }).text, /changed since the consent card/);
    assert.deepEqual(fx.shown, ["answered", "launcher"]);
    assert.deepEqual(fx.events, ["welcome"]);
  });

  it("grants and launches when the definition is unchanged", async () => {
    const pending: ConsentPending = {
      chatId: "c1",
      projectId: "p1",
      agentName: "agent",
      agentDefinition: { command: "agent", args: [] },
      purpose: { kind: "launch" },
    };
    const fx = fixture({ pending });
    fx.handlers.handle({ command: "consent/accept", target: { kind: "consent", projectId: "p1", chatId: "c1" }, intent: { command: "consent/accept", chatId: "c1" } });
    await fx.flush();
    assert.deepEqual(fx.events, ["durable", "launch"]);
  });

  it("declines back to the launcher", () => {
    const fx = fixture();
    fx.handlers.handle({ command: "consent/decline", target: { kind: "consent", projectId: "p1", chatId: "c1" }, intent: { command: "consent/decline", chatId: "c1" } });
    assert.deepEqual(fx.shown, ["answered", "launcher"]);
    assert.deepEqual(fx.events, ["welcome"]);
  });
});


describe("launchConsent over a covered chat (standalone server)", () => {
  it("a refused consent/accept restores the covered chat view instead of the launcher", async () => {
    let failFlush = false;
    const project = createFakeProject("p1", [{ chatId: "chat-a" }], {
      catalog: [ENTRY],
      consentGranted: false,
      consentFlush: async () => { if (failFlush) throw new Error("disk full"); },
    });
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => [ENTRY] });
    const client = await channel.connect();
    try {
      const activatedFrom = client.frames.length;
      client.send({ command: "overview/activate", projectId: "p1", chatId: "chat-a" });
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === "chat-a",
        "chat A presented",
        activatedFrom,
      );
      const cardFrom = client.frames.length;
      client.send({ command: "welcome/click", projectId: "p1", name: "agent", chatId: "chat-a" });
      const card = await client.waitFor(
        frame => frame.t === "view" && frame.view === "consent",
        "consent card covering chat A",
        cardFrom,
      );
      failFlush = true;
      const acceptedFrom = client.frames.length;
      client.send({ command: "consent/accept", projectId: "p1", chatId: card.chatId });
      await client.waitFor(
        frame => frame.t === "notice" && frame.code === "consent.not-saved",
        "consent.not-saved notice",
        acceptedFrom,
      );
      await client.settle(100);
      const views = client.frames.slice(acceptedFrom).filter(frame => frame.t === "view");
      assert.deepEqual(views.map(frame => frame.view), ["welcome", "show-chat"], "the welcome view ends the start, so the client offers its first message again");
      assert.equal(views.at(-1)?.view, "show-chat", "covered chat restored, not the launcher");
      assert.equal(views.at(-1)?.chatId, "chat-a");
      assert.ok(
        client.frames.slice(acceptedFrom).some(frame => frame.t === "snapshot" && frame.chatId === "chat-a"),
        "covered chat snapshot replayed",
      );
    } finally {
      client.close();
      await channel.close();
    }
  });
});
