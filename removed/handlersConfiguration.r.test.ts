// Extracted from ./handlersConfiguration.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E1 (R-1): configuration handler unit tests through a fake ctx, including
// the 8C removal state machine wiring.

import assert from "node:assert/strict";
import type { EffectiveAgentDefinition } from "../src/discovery/catalog.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import type { AgentDefinitionRemoveRequest, AgentDefinitionSaveRequest } from "../src/server/agentDefinitions.js";
import type { MutationResult } from "../src/server/agentDefinitionStoreSupport.js";
import {
  type RemovalState,
} from "../src/server/confirmationState.js";
import { sameAgentRemovalPlan } from "../src/server/channel.js";
import { createFakeProject, createFakeProjects } from "./support/fakeRootChannel.js";
import {
  createConfigurationHandlers,
  type ConfigurationHandlers,
  type ConfigurationHandlersCtx,
} from "../src/server/handlers/configuration.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

const ENTRY: EffectiveAgentDefinition = {
  name: "agent",
  scope: "project",
  agentDefinition: { command: "agent", args: [] },
  entryRevision: "rev-1",
  layers: { project: { agentDefinition: { command: "agent", args: [] }, revision: "rev-1" } },
};

type Fixture = {
  handlers: ConfigurationHandlers;
  frames: unknown[];
  logs: string[];
  publishes: string[];
  state(): RemovalState;
};

function fixture(options: {
  entries?: EffectiveAgentDefinition[];
  saveResult?: MutationResult;
  removeResult?: MutationResult;
} = {}): Fixture {
  const frames: unknown[] = [];
  const logs: string[] = [];
  const publishes: string[] = [];
  const project = createFakeProject("p1", [{ chatId: "chat-1" }]);
  const ctx: ConfigurationHandlersCtx = {
    deps: {
      projects: createFakeProjects(project),
      snapshotFor: async () => options.entries ?? [ENTRY],
      saveAgentDefinition: async (_request: AgentDefinitionSaveRequest) => options.saveResult ?? {
        ok: true,
        scope: "project",
        entryRevision: "rev-1",
        revision: "rev-2",
        created: true,
      },
      removeAgentDefinition: async (request: AgentDefinitionRemoveRequest) => options.removeResult ?? {
        ok: true,
        scope: request.scope,
        entryRevision: request.expectedRevision,
        revision: "rev-2",
        created: false,
      },
    },
    send: message => { frames.push(message); },
    log: line => { logs.push(line); },
    runSafely: (_label, work) => { void work; },
    publishEffective: (projectId, changed) => { publishes.push(`${projectId}:${changed.join(",")}`); },
    publishEffectiveEverywhere: changed => { publishes.push(`all:${changed.join(",")}`); },
    sameAgentRemovalPlan,
    state: { boundProjectId: "p1" },
  };
  const handlers = createConfigurationHandlers(ctx);
  return { handlers, frames, logs, publishes, state: () => handlers.removalState() };
}

describe("8E1 configuration handlers", () => {

  it("rejects a command outside the family at compile time", () => {
    const fx = fixture();
    const outside: Authorized<"settings/read"> = { command: "settings/read", target: { kind: "settings", projectId: "p1" } };
    // @ts-expect-error settings/read is outside the configuration family
    fx.handlers.handle(outside);
    assert.ok(fx.handlers);
  });
});
