// 8E1 (R-1): launch/consent handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import { createFakeProject } from "./support/fakeRootChannel.js";
import {
  createLaunchConsentHandlers,
  type ConsentPending,
  type LaunchConsentHandlers,
  type LaunchConsentHandlersCtx,
} from "../src/server/handlers/launchConsent.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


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
  surfaces: unknown[];
  views: string[];
  events: string[];
  runtime: ProjectRuntime;
} {
  const frames: unknown[] = [];
  const logs: string[] = [];
  const surfaces: unknown[] = [];
  const views: string[] = [];
  let currentView: LaunchConsentHandlersCtx["state"]["view"] = "welcome";
  const events: string[] = [];
  const runtime = consented(createFakeProject("p1").runtime, options.hasConsent ?? false);
  const ctx: LaunchConsentHandlersCtx = {
    deps: { catalogFor: () => options.entries ?? [ENTRY] },
    send: message => { frames.push(message); },
    log: collectLog(line => { logs.push(line); }),
    runSafely: (_label, work) => { void work; },
    authorizedRuntime: () => runtime,
    consentPending: () => options.pending,
    setSurface: surface => { surfaces.push(surface); },
    state: {
      get view() { return currentView; },
      set view(next) { currentView = next; views.push(next); },
    },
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
  return { handlers: createLaunchConsentHandlers(ctx), frames, logs, surfaces, views, events, runtime };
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
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((fx.frames[0] as { t?: unknown }).t, "configuration/missing-agent-definition");
    assert.equal(fx.events.length, 0);
  });

  it("launches a consented agent after the durable write", async () => {
    const fx = fixture({ hasConsent: true });
    fx.handlers.handle(WELCOME);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.events, ["durable", "launch"]);
  });

  it("shows the consent card for a new agent definition", async () => {
    const fx = fixture({ hasConsent: false });
    fx.handlers.handle(WELCOME);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.events, ["card"]);
  });

  it("returns to welcome when consent/accept has no matching pending consent", () => {
    const fx = fixture({ pending: undefined });
    fx.handlers.handle({ command: "consent/accept", target: { kind: "consent", projectId: "p1", chatId: "c1" }, intent: { command: "consent/accept", chatId: "c1" } });
    assert.deepEqual(fx.views, ["welcome"]);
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
    assert.deepEqual(fx.views, ["welcome"]);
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
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((fx.frames[0] as { t?: unknown }).t, "notice");
    assert.match((fx.frames[0] as { text: string }).text, /changed since the consent card/);
    assert.deepEqual(fx.views, ["welcome"]);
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
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fx.events, ["durable", "launch"]);
  });

  it("declines back to the launcher", () => {
    const fx = fixture();
    fx.handlers.handle({ command: "consent/decline", target: { kind: "consent", projectId: "p1", chatId: "c1" }, intent: { command: "consent/decline", chatId: "c1" } });
    assert.deepEqual(fx.surfaces, [{ kind: "launcher" }]);
    assert.deepEqual(fx.views, ["welcome"]);
    assert.deepEqual(fx.events, ["welcome"]);
  });
});
