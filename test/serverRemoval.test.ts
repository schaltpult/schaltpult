// 42-04 (CONF-04): scoped, confirmed agent removal. Real channel authority over
// a real HTTP/WS socket against real ProjectRuntimes with an in-memory SDK pair
// (no child processes — nothing can hold mocha open). Every state root, config
// file and project directory is a temp directory.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import WebSocket from "ws";
import { waitForFrame } from "./support/wsClient.js";
import { createRuntimeAuthorization } from "../src/server/auth.js";
import { createViewChannel, sameAgentRemovalPlan } from "../src/server/channel.js";
import type { ViewChannelDeps } from "../src/server/channelDeps.js";
import type { AgentRemovalPlan } from "../src/server/confirmationState.js";
import { createProjectEvents } from "../src/server/projectEvents.js";
import { createProjectRuntimes, type ProjectRuntimes } from "../src/server/projects.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createStandalonePorts, settleUnsupportedBrowserElicitations } from "../src/server/standalonePorts.js";
import { createAgentDefinitionResolver, type AgentDefinitionResolver } from "../src/server/agentDefinitions.js";
import { createConfigurationStore } from "../src/server/configurationStore.js";
import { createConsentFile, type ConsentFile } from "../src/server/consentFile.js";
import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import { settle } from "./support/serverWaits.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import { createMockAgent } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";

type Fixture = {
  stateDir: string;
  configPath: string;
  projects: ProjectRuntimes;
  agentDefinitions: AgentDefinitionResolver;
  consent: ConsentFile;
  origin: string;
  cookie: string;
  dispose(): Promise<void>;
};

type View = {
  send(message: Record<string, unknown>): void;
  waitFor(predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>;
  close(): void;
};

async function fixture(global: Record<string, unknown> = {
  shared: { command: "mock", args: ["--global"] },
  other: { command: "mock", args: ["--other"] },
}, overrides: { removeAgentDefinition?: ViewChannelDeps["removeAgentDefinition"] } = {}): Promise<Fixture> {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-removal-state-"));
  const configPath = join(stateDir, "agents.json");
  await writeFile(configPath, JSON.stringify(global, null, 2), "utf8");
  const configuration = createConfigurationStore({ stateDir, log: noopLog });
  const agentDefinitions = createAgentDefinitionResolver({ configPath, configuration, log: noopLog });
  const consent = createConsentFile({ stateDir, log: noopLog });
  await Promise.all([agentDefinitions.load(), consent.load()]);
  const projects = createProjectRuntimes(createProjectCatalog({ stateDir, log: noopLog }), {
    catalogFor: projectId => agentDefinitions.forSpawn(projectId),
    consent: projectId => consent.store(projectId),
  });
  const basePorts = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" });
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
  const server = createServer();
  const channel = createViewChannel(server, auth, {
    projects,
    ports: { ...basePorts, createHostDeps: () => makeHostDeps() },
    runtimeId: "removal-runtime",
    catalogFor: projectId => agentDefinitions.forSpawn(projectId),
    saveAgentDefinition: request => agentDefinitions.save(request),
    removeAgentDefinition: overrides.removeAgentDefinition ?? (request => agentDefinitions.remove(request)),
    snapshotFor: projectId => agentDefinitions.snapshot(projectId),
    projectEvents: createProjectEvents(),
    log: noopLog,
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    stateDir,
    configPath,
    projects,
    agentDefinitions,
    consent,
    origin,
    cookie,
    dispose: async () => {
      channel.dispose();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

function makeHostDeps(): HostAggregateDeps {
  const ports = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" });
  const profile = ports.browserClientProfile();
  return {
    spawnAgent: (() => ({
      child: {} as ChildProcess,
      mechanism: "posix" as const,
      exited: new Promise<never>(() => {}),
      kill: async () => {},
      forceKill() {},
      onStderrLine: () => {},
      onCrash: () => {},
    } satisfies SpawnedAgent)),
    createConnection: (_child: unknown, hooks: Parameters<typeof registerAgentRequestHandlers>[1]) => {
      const agent = createMockAgent();
      const settled = settleUnsupportedBrowserElicitations(hooks as never, noopLog);
      const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "removal-test" }), settled), settled);
      const conn: ClientConnection = app.connect(agent.app);
      return testV1Connection(conn, profile);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent,
    isAuthRequired,
    log: noopLog,
  };
}

async function addProject(fx: Fixture): Promise<string> {
  const selected = await fx.projects.select(await realpath(await mkdtemp(join(tmpdir(), "acp-removal-project-"))));
  if (!selected.ok) throw new Error(selected.reason);
  return selected.projectId;
}

async function startChat(fx: Fixture, projectId: string, name: string): Promise<string> {
  const runtime = fx.projects.get(projectId)!;
  const entry = fx.agentDefinitions.forSpawn(projectId).find(candidate => candidate.name === name);
  assert.ok(entry, `${name} must resolve for ${projectId}`);
  runtime.consent.grant(entry.name, entry.agentDefinition);
  const { application } = runtime.activate({ catalog: () => fx.agentDefinitions.forSpawn(projectId), createHostDeps: () => makeHostDeps(), log: noopLog });
  const outcome = await application.service.startConversation(entry, { cwdDir: runtime.canonicalDir });
  if (outcome.status !== "started") throw new Error(outcome.status);
  return outcome.chatId;
}

function openView(fx: Fixture): Promise<View> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${fx.origin.replace("http:", "ws:")}/api/stream`, { headers: { origin: fx.origin, cookie: fx.cookie } });
    const frames: Record<string, unknown>[] = [];
    ws.on("message", data => { try { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); } catch { /* ignore */ } });
    ws.on("unexpected-response", (_req, res) => { res.resume(); reject(new Error(`upgrade refused: ${res.statusCode}`)); });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      send: message => ws.send(JSON.stringify(message)),
      waitFor(predicate) { return waitForFrame(ws, frames, predicate); },
      close: () => ws.close(),
    }));
  });
}

async function setOverride(fx: Fixture, projectId: string, name: string, agentDefinition: { command: string; args?: string[] }): Promise<string> {
  const saved = await fx.agentDefinitions.save({ projectId, scope: "project", name, agentDefinition, expectedRevision: null });
  if (!saved.ok) throw new Error(saved.reason);
  if (saved.entryRevision === null) throw new Error("project save returned no entry revision");
  return saved.entryRevision;
}

function affectedOf(plan: AgentRemovalPlan): Array<{ projectId: string; chatIds: string[] }> {
  return plan.affected;
}

describe("scoped agent removal (CONF-04)", () => {
  it("retires only the inheriting project's chats and leaves an override project running", async () => {
    const fx = await fixture();
    try {
      const inheritor = await addProject(fx);
      const overrideProject = await addProject(fx);
      await setOverride(fx, overrideProject, "shared", { command: "mock", args: ["--override"] });
      const inheritorChat = await startChat(fx, inheritor, "shared");
      const overrideChat = await startChat(fx, overrideProject, "shared");
      // The override project can also hold the (now superseded) global tuple,
      // e.g. granted before its override existed.
      const overrideConsent = fx.projects.get(overrideProject)!.consent;
      overrideConsent.grant("shared", { command: "mock", args: ["--global"] });
      await overrideConsent.flush();
      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-remove-plan", projectId: inheritor, name: "shared", scope: "global" });
        const planned = await view.waitFor(frame => frame.t === "configuration/removal-plan");
        const plan = planned.plan as AgentRemovalPlan;
        assert.equal(plan.scope, "global");
        assert.deepEqual(affectedOf(plan), [{ projectId: inheritor, chatIds: [inheritorChat] }]);
        assert.equal(plan.reveals, "none");

        view.send({ command: "configuration/agent-remove-confirm", projectId: inheritor, name: "shared" });
        const complete = await view.waitFor(frame => frame.t === "configuration/removal-complete");
        assert.deepEqual(complete.closed, [inheritorChat]);
        assert.equal(complete.revealed, "none");

        assert.equal(fx.projects.get(inheritor)!.application()!.registry.get(inheritorChat), undefined);
        assert.ok(fx.projects.get(overrideProject)!.application()!.registry.get(overrideChat), "override project keeps its chat");
        const global = JSON.parse(await readFile(fx.configPath, "utf8")) as Record<string, unknown>;
        assert.equal("shared" in global, false);
        assert.equal(overrideConsent.has("shared", { command: "mock", args: ["--global"] }), false, "the removed global tuple is revoked on an override project");
        assert.ok(overrideConsent.has("shared", { command: "mock", args: ["--override"] }), "the unrelated override tuple survives");
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });

  it("renews when a chat appears after the plan was shown, then tears down only on reconfirmation", async function () {
    this.timeout(10000);
    const fx = await fixture();
    try {
      const first = await addProject(fx);
      const second = await addProject(fx);
      const firstChat = await startChat(fx, first, "shared");
      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-remove-plan", projectId: first, name: "shared", scope: "global" });
        const planned = await view.waitFor(frame => frame.t === "configuration/removal-plan");
        // A selected runtime with no matching chat still appears with no chats.
        assert.deepEqual(
          affectedOf(planned.plan as AgentRemovalPlan),
          [{ projectId: first, chatIds: [firstChat] }, { projectId: second, chatIds: [] }].sort((a, b) => a.projectId.localeCompare(b.projectId)),
        );

        // A chat created after the plan was shown forces a fresh confirmation.
        const secondChat = await startChat(fx, second, "shared");
        view.send({ command: "configuration/agent-remove-confirm", projectId: first, name: "shared" });
        const renewed = await view.waitFor(frame => frame.t === "configuration/removal-renewed");
        const renewedPlan = renewed.plan as AgentRemovalPlan;
        assert.deepEqual(affectedOf(renewedPlan).map(group => group.projectId), [first, second].sort((a, b) => a.localeCompare(b)));
        assert.deepEqual(affectedOf(renewedPlan).find(group => group.projectId === second)!.chatIds, [secondChat]);
        // Nothing was torn down by the renewal.
        assert.ok(fx.projects.get(first)!.application()!.registry.get(firstChat));
        assert.ok(fx.projects.get(second)!.application()!.registry.get(secondChat));

        view.send({ command: "configuration/agent-remove-confirm", projectId: first, name: "shared" });
        const complete = await view.waitFor(frame => frame.t === "configuration/removal-complete");
        assert.deepEqual([...(complete.closed as string[])].sort(), [firstChat, secondChat].sort());
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });

  it("a repeated confirm after completion is inert", async () => {
    const fx = await fixture();
    try {
      const project = await addProject(fx);
      const chatId = await startChat(fx, project, "shared");
      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-remove-plan", projectId: project, name: "shared", scope: "global" });
        await view.waitFor(frame => frame.t === "configuration/removal-plan");
        view.send({ command: "configuration/agent-remove-confirm", projectId: project, name: "shared" });
        await view.waitFor(frame => frame.t === "configuration/removal-complete");

        view.send({ command: "configuration/agent-remove-confirm", projectId: project, name: "shared" });
        await view.waitFor(frame => frame.t === "configuration/removal-inert");
        assert.equal(fx.projects.get(project)!.application()!.registry.get(chatId), undefined);
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });

  it("refuses an unknown name explicitly", async () => {
    const fx = await fixture();
    try {
      const project = await addProject(fx);
      const view = await openView(fx);
      try {
        const before = await readFile(fx.configPath, "utf8");
        view.send({ command: "configuration/agent-remove-plan", projectId: project, name: "demo-agent", scope: "global" });
        const refused = await view.waitFor(frame => frame.t === "configuration/removal-refused");
        assert.equal(refused.reason, "not-found");
        assert.equal(refused.name, "demo-agent");
        assert.equal(await readFile(fx.configPath, "utf8"), before, "a refused removal plan writes nothing");
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });

  it("a failing retirement reports survivors, deletes no entry and revokes no grant", async () => {
    const fx = await fixture();
    try {
      const project = await addProject(fx);
      const chatId = await startChat(fx, project, "shared");
      const entry = fx.projects.get(project)!.application()!.registry.get(chatId)!;
      entry.chat.close = async () => { throw new Error("close refused"); };
      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-remove-plan", projectId: project, name: "shared", scope: "global" });
        await view.waitFor(frame => frame.t === "configuration/removal-plan");
        view.send({ command: "configuration/agent-remove-confirm", projectId: project, name: "shared" });
        const partial = await view.waitFor(frame => frame.t === "configuration/removal-partial");
        assert.equal(partial.stage, "retirement");
        assert.deepEqual(partial.survivors, [chatId]);
        assert.equal(partial.entryRemoved, false);
        assert.equal(partial.grantsRevoked, false);
        const global = JSON.parse(await readFile(fx.configPath, "utf8")) as Record<string, unknown>;
        assert.ok("shared" in global, "entry survives a failed retirement");
        assert.ok(fx.projects.get(project)!.consent.has("shared", { command: "mock", args: ["--global"] }));
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });

  it("a failed durable revoke is a partial removal outcome, not a log line", async () => {
    const fx = await fixture();
    try {
      const project = await addProject(fx);
      await startChat(fx, project, "shared");
      const runtime = fx.projects.get(project)!;
      await runtime.consent.flush();
      runtime.consent.flush = () => Promise.reject(new Error("consent write failed"));
      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-remove-plan", projectId: project, name: "shared", scope: "global" });
        await view.waitFor(frame => frame.t === "configuration/removal-plan");
        view.send({ command: "configuration/agent-remove-confirm", projectId: project, name: "shared" });
        const complete = await view.waitFor(frame => frame.t === "configuration/removal-complete");
        const failures = complete.revokeFailures as Array<{ projectId: string; reason: string }>;
        assert.ok(Array.isArray(failures));
        assert.equal(failures.some(entry => entry.projectId === project && /consent write failed/.test(entry.reason)), true);
        // The entry is removed and the in-memory grant is gone; only durability failed.
        const global = JSON.parse(await readFile(fx.configPath, "utf8")) as Record<string, unknown>;
        assert.equal("shared" in global, false);
        assert.equal(runtime.consent.has("shared", { command: "mock", args: ["--global"] }), false);
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });

  it("override removal reports a failed durable revoke on configuration/removed", async () => {
    const fx = await fixture();
    try {
      const project = await addProject(fx);
      const revision = await setOverride(fx, project, "shared", { command: "mock", args: ["--override"] });
      await startChat(fx, project, "shared");
      const consent = fx.projects.get(project)!.consent;
      await consent.flush();
      consent.flush = () => Promise.reject(new Error("consent write failed"));
      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-definition-remove", projectId: project, scope: "project", name: "shared", expectedRevision: revision });
        const removed = await view.waitFor(frame => frame.t === "configuration/removed");
        assert.equal(removed.grantsRevoked, false);
        const failures = removed.revokeFailures as Array<{ projectId: string }>;
        assert.equal(failures.some(entry => entry.projectId === project), true);
        assert.equal(consent.has("shared", { command: "mock", args: ["--override"] }), false);
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });

  it("remove override deletes only the project entry, keeps the chat live and revokes exactly its tuple", async () => {
    const fx = await fixture();
    try {
      const project = await addProject(fx);
      const revision = await setOverride(fx, project, "shared", { command: "mock", args: ["--override"] });
      const chatId = await startChat(fx, project, "shared");
      const consent = fx.projects.get(project)!.consent;
      // The global tuple is unrelated to the removed override tuple.
      consent.grant("shared", { command: "mock", args: ["--global"] });
      consent.grant("other", { command: "mock", args: ["--other"] });
      await consent.flush();

      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-definition-remove", projectId: project, scope: "project", name: "shared", expectedRevision: revision });
        const removed = await view.waitFor(frame => frame.t === "configuration/removed");
        assert.equal(removed.revealed, "global");
        assert.ok(fx.projects.get(project)!.application()!.registry.get(chatId), "override removal never stops a process");
        assert.deepEqual(fx.agentDefinitions.forSpawn(project).find(entry => entry.name === "shared")!.agentDefinition.args, ["--global"]);
        assert.equal(consent.has("shared", { command: "mock", args: ["--override"] }), false);
        assert.ok(consent.has("shared", { command: "mock", args: ["--global"] }), "the unrelated tuple survives");
        assert.ok(consent.has("other", { command: "mock", args: ["--other"] }), "another agent's grant survives");

        // Durable across restart: only the removed tuple is gone.
        const reloaded = createConsentFile({ stateDir: fx.stateDir, log: noopLog });
        await reloaded.load();
        const afterRestart = reloaded.store(project);
        assert.equal(afterRestart.has("shared", { command: "mock", args: ["--override"] }), false);
        assert.ok(afterRestart.has("shared", { command: "mock", args: ["--global"] }));
        assert.ok(afterRestart.has("other", { command: "mock", args: ["--other"] }));
        const global = JSON.parse(await readFile(fx.configPath, "utf8")) as Record<string, unknown>;
        assert.ok("shared" in global, "the global entry is untouched by an override removal");
      } finally {
        view.close();
      }
      await settle();
    } finally {
      await fx.dispose();
    }
  });

  it("presents a stably sorted affected set and treats reordered-equal sets as unchanged", async () => {
    const fx = await fixture();
    try {
      const first = await addProject(fx);
      const second = await addProject(fx);
      await startChat(fx, first, "shared");
      await startChat(fx, second, "shared");
      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-remove-plan", projectId: first, name: "shared", scope: "global" });
        const planned = await view.waitFor(frame => frame.t === "configuration/removal-plan");
        const plan = planned.plan as AgentRemovalPlan;
        const projectIds = plan.affected.map(group => group.projectId);
        // The plan orders project ids with localeCompare; random ids mixing
        // "_"/"-" with letters would otherwise make a code-unit sort flaky.
        assert.deepEqual(projectIds, [...projectIds].sort((a, b) => a.localeCompare(b)));
        for (const group of plan.affected) assert.deepEqual(group.chatIds, [...group.chatIds].sort());

        const reversed: AgentRemovalPlan = {
          ...plan,
          affected: [...plan.affected].reverse().map(group => ({ projectId: group.projectId, chatIds: [...group.chatIds].reverse() })),
        };
        assert.equal(sameAgentRemovalPlan(plan, reversed), true);
        const changed: AgentRemovalPlan = {
          ...plan,
          affected: plan.affected.map((group, index) => index === 0 ? { projectId: group.projectId, chatIds: [...group.chatIds, "chat-new"] } : group),
        };
        assert.equal(sameAgentRemovalPlan(plan, changed), false);
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });

  it("renews when the removed entry's revision changes after the plan was shown", async () => {
    const fx = await fixture();
    try {
      const project = await addProject(fx);
      const chatId = await startChat(fx, project, "shared");
      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-remove-plan", projectId: project, name: "shared", scope: "global" });
        const planned = await view.waitFor(frame => frame.t === "configuration/removal-plan");
        const shown = planned.plan as AgentRemovalPlan;

        // Another tab edits the same global entry: the shown entryRevision is
        // no longer the current one.
        const edited = await fx.agentDefinitions.save({
          projectId: project,
          scope: "global",
          name: "shared",
          agentDefinition: { command: "mock", args: ["--edited"] },
          expectedRevision: shown.entryRevision,
        });
        assert.equal(edited.ok, true);
        if (!edited.ok || edited.entryRevision === null) return;
        assert.notEqual(edited.entryRevision, shown.entryRevision);

        view.send({ command: "configuration/agent-remove-confirm", projectId: project, name: "shared" });
        const renewed = await view.waitFor(frame => frame.t === "configuration/removal-renewed");
        assert.equal((renewed.plan as AgentRemovalPlan).entryRevision, edited.entryRevision);
        assert.ok(fx.projects.get(project)!.application()!.registry.get(chatId), "renewal never tears down");
        const stillThere = JSON.parse(await readFile(fx.configPath, "utf8")) as Record<string, unknown>;
        assert.ok("shared" in stillThere, "renewal writes nothing");

        // Only the reconfirmed plan (now current) performs the removal.
        view.send({ command: "configuration/agent-remove-confirm", projectId: project, name: "shared" });
        const complete = await view.waitFor(frame => frame.t === "configuration/removal-complete");
        assert.deepEqual(complete.closed, [chatId]);
        const after = JSON.parse(await readFile(fx.configPath, "utf8")) as Record<string, unknown>;
        assert.equal("shared" in after, false);
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });

  it("removes an agent with zero live chats without any retirement work", async () => {
    const fx = await fixture();
    try {
      const project = await addProject(fx);
      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-remove-plan", projectId: project, name: "shared", scope: "global" });
        const planned = await view.waitFor(frame => frame.t === "configuration/removal-plan");
        assert.deepEqual((planned.plan as AgentRemovalPlan).affected, [{ projectId: project, chatIds: [] }]);

        view.send({ command: "configuration/agent-remove-confirm", projectId: project, name: "shared" });
        const complete = await view.waitFor(frame => frame.t === "configuration/removal-complete");
        assert.deepEqual(complete.closed, []);
        const after = JSON.parse(await readFile(fx.configPath, "utf8")) as Record<string, unknown>;
        assert.equal("shared" in after, false);
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });

  it("reports processes stopped when the write fails after retirement, never a rollback", async () => {
    const fx = await fixture(undefined, {
      removeAgentDefinition: async () => ({
        ok: false,
        reason: "write-failed",
        scope: "global",
        entryRevision: null,
        revision: null,
        current: null,
        diagnostic: "disk full",
      }),
    });
    try {
      const project = await addProject(fx);
      const chatId = await startChat(fx, project, "shared");
      const view = await openView(fx);
      try {
        view.send({ command: "configuration/agent-remove-plan", projectId: project, name: "shared", scope: "global" });
        await view.waitFor(frame => frame.t === "configuration/removal-plan");
        view.send({ command: "configuration/agent-remove-confirm", projectId: project, name: "shared" });
        const partial = await view.waitFor(frame => frame.t === "configuration/removal-partial");
        assert.equal(partial.stage, "write");
        assert.equal(partial.reason, "write-failed");
        assert.equal(partial.processesStopped, 1);
        assert.deepEqual(partial.closed, [chatId]);
        assert.deepEqual(partial.survivors, []);
        assert.equal(partial.entryRemoved, false);
        assert.equal(partial.grantsRevoked, false);

        // Truthful state: the chat is gone, the entry and its grant survive.
        assert.equal(fx.projects.get(project)!.application()!.registry.get(chatId), undefined);
        const global = JSON.parse(await readFile(fx.configPath, "utf8")) as Record<string, unknown>;
        assert.ok("shared" in global, "write failure leaves the entry in place");
        assert.ok(fx.projects.get(project)!.consent.has("shared", { command: "mock", args: ["--global"] }));
      } finally {
        view.close();
      }
    } finally {
      await fx.dispose();
    }
  });
});
