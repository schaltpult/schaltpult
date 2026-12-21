// Extracted from ./handlersLaunchConsent.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E1 (R-1): launch/consent handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import type { ProjectRuntime } from "../src/server/projects.js";
import { createFakeProject } from "./support/fakeRootChannel.js";
import {
  createLaunchConsentHandlers,
  type ConsentPending,
  type LaunchConsentHandlers,
  type LaunchConsentHandlersCtx,
} from "../src/server/handlers/launchConsent.js";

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
    log: line => { logs.push(line); },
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
    consentIsDurable: async () => {
      events.push("durable");
      return options.durable ?? true;
    },
  };
  return { handlers: createLaunchConsentHandlers(ctx), frames, logs, surfaces, views, events, runtime };
}

describe("8E1 launchConsent handlers", () => {

  it("rejects a command outside the family at compile time", () => {
    const fx = fixture();
    const outside: Authorized<"settings/read"> = { command: "settings/read", target: { kind: "settings", projectId: "p1" } };
    // @ts-expect-error settings/read is outside the launch/consent family
    fx.handlers.handle(outside);
    assert.ok(fx.handlers);
  });
});
