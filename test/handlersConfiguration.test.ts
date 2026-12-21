// 8E1 (R-1): configuration handler unit tests through a fake ctx, including
// the 8C removal state machine wiring.

import assert from "node:assert/strict";
import type { EffectiveAgentDefinition } from "../src/discovery/catalog.js";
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
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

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
    log: collectLog((line) => { logs.push(line); }),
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
  it("answers configuration/read with the management snapshot", async () => {
    const fx = fixture();
    fx.handlers.handle({ command: "configuration/read", target: { kind: "configuration", projectId: "p1" } });
    await new Promise(resolve => setImmediate(resolve));
    const frame = fx.frames[0] as { t?: unknown; entries?: unknown; revision?: unknown };
    assert.equal(frame.t, "configuration/management");
    assert.deepEqual(frame.entries, [ENTRY]);
    assert.equal(typeof frame.revision, "string");
  });

  it("answers a successful and a refused agent-definition-save", async () => {
    const ok = fixture();
    ok.handlers.handle({
      command: "configuration/agent-definition-save",
      target: { kind: "configuration", projectId: "p1" },
      payload: { scope: "project", name: "agent", agentDefinition: { command: "agent", args: [] }, expectedRevision: null },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((ok.frames[0] as { t?: unknown }).t, "configuration/saved");
    assert.deepEqual(ok.publishes, ["p1:agent"]);

    const rejected = fixture({ saveResult: {
      ok: false,
      reason: "stale",
      scope: "project",
      entryRevision: "rev-1",
      revision: "rev-2",
      current: null,
    } });
    rejected.handlers.handle({
      command: "configuration/agent-definition-save",
      target: { kind: "configuration", projectId: "p1" },
      payload: { scope: "project", name: "agent", agentDefinition: { command: "agent", args: [] }, expectedRevision: "rev-1" },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((rejected.frames[0] as { t?: unknown }).t, "configuration/rejected");
  });

  it("answers a refused agent-definition-remove", async () => {
    const fx = fixture({ removeResult: {
      ok: false,
      reason: "stale",
      scope: "project",
      entryRevision: null,
      revision: "rev-2",
      current: null,
    } });
    fx.handlers.handle({
      command: "configuration/agent-definition-remove",
      target: { kind: "configuration", projectId: "p1" },
      payload: { scope: "project", name: "agent", expectedRevision: "rev-1" },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((fx.frames[0] as { t?: unknown }).t, "configuration/rejected");
    assert.equal((fx.frames[0] as { operation?: unknown }).operation, "remove");
  });

  it("forwards the config-error diagnostic on a refused agent-definition-save", async () => {
    const fx = fixture({ saveResult: {
      ok: false,
      reason: "config-error",
      scope: "project",
      entryRevision: null,
      revision: "rev-2",
      current: null,
      diagnostic: "project p1 configuration record is invalid",
    } });
    fx.handlers.handle({
      command: "configuration/agent-definition-save",
      target: { kind: "configuration", projectId: "p1" },
      payload: { scope: "project", name: "agent", agentDefinition: { command: "agent", args: [] }, expectedRevision: null },
    });
    await new Promise(resolve => setImmediate(resolve));
    const rejected = fx.frames[0] as { t?: unknown; reason?: unknown; diagnostic?: unknown };
    assert.equal(rejected.t, "configuration/rejected");
    assert.equal(rejected.reason, "config-error");
    assert.equal(rejected.diagnostic, "project p1 configuration record is invalid");
  });

  it("refuses an agent-remove-plan when the entry is gone", async () => {
    const fx = fixture({ entries: [] });
    fx.handlers.handle({
      command: "configuration/agent-remove-plan",
      target: { kind: "configuration", projectId: "p1" },
      payload: { name: "agent", scope: "project" },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((fx.frames[0] as { t?: unknown }).t, "configuration/removal-refused");
    assert.deepEqual(fx.state(), { phase: "none" });
  });

  it("plans and confirms the removal through the 8C state", async () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "configuration/agent-remove-plan",
      target: { kind: "configuration", projectId: "p1" },
      payload: { name: "agent", scope: "project" },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((fx.frames[0] as { t?: unknown }).t, "configuration/removal-plan");
    assert.equal(fx.state().phase, "planned");

    fx.handlers.handle({
      command: "configuration/agent-remove-confirm",
      target: { kind: "configuration", projectId: "p1" },
      payload: { name: "agent" },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((fx.frames[1] as { t?: unknown }).t, "configuration/removal-complete");
    assert.deepEqual(fx.publishes, ["p1:agent"]);
    assert.deepEqual(fx.state(), { phase: "none" });
  });

  it("answers an inert confirm without a pending plan", () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "configuration/agent-remove-confirm",
      target: { kind: "configuration", projectId: "p1" },
      payload: { name: "agent" },
    });
    assert.deepEqual(fx.frames, [{ t: "configuration/removal-inert", name: "agent" }]);
  });

  it("cancels a pending plan", async () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "configuration/agent-remove-plan",
      target: { kind: "configuration", projectId: "p1" },
      payload: { name: "agent", scope: "project" },
    });
    await new Promise(resolve => setImmediate(resolve));
    fx.handlers.handle({
      command: "configuration/agent-remove-cancel",
      target: { kind: "configuration", projectId: "p1" },
    });
    assert.deepEqual(fx.frames[1], { t: "configuration/removal-cancelled" });
    assert.deepEqual(fx.state(), { phase: "none" });
  });
});
