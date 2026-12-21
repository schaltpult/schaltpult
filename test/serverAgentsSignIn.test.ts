// 57-06 (HIST-02/05): explicit, per-operation discovery sign-in over the real
// channel and a real stdio ACP agent. The host projects one row per advertised
// method; an agent-type click authenticates on the slot's OWN operation and
// performs exactly one same-connection retry. Terminal and unknown methods
// send nothing, one tab never answers another tab's parked operation, late
// results are fenced by the slot token and no chat/auth frame is produced.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pidsOf } from "./support/serverWaits.js";
import { startUploadServer, type UploadFrame, type UploadClient, type UploadServer } from "./support/uploadServerHarness.js";
import { delay } from "./support/ticks.js";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const AGENT = "smoke";

const STALE_STATUS = "That sign-in method is no longer available. Refresh to try again.";
const FAILED_STATUS = "Sign-in did not complete. Choose a method to try again.";
const TERMINAL_SECRET = "terminal-secret-value";
const TERMINAL_ENV_NAME = "HISTORY_TERMINAL_TOKEN";


async function waitForPidExit(pid: number, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await delay(25);
  }
  throw new Error(`pid ${pid} is still alive`);
}

function rowsOf(frame: UploadFrame): Array<Record<string, unknown>> {
  const snapshot = frame.snapshot as { rows?: unknown } | undefined;
  return Array.isArray(snapshot?.rows) ? snapshot!.rows as Array<Record<string, unknown>> : [];
}

function rowsOfLast(client: UploadClient): Array<Record<string, unknown>> {
  const frames = client.frames.filter(frame => frame.t === "agents");
  return frames.length === 0 ? [] : rowsOf(frames[frames.length - 1]!);
}

function lastAgentsFrame(client: UploadClient): UploadFrame | undefined {
  const frames = client.frames.filter(frame => frame.t === "agents");
  return frames[frames.length - 1];
}

function labels(rows: Array<Record<string, unknown>>): string[] {
  return rows.filter(row => row.type === "hint").map(row => String(row.label));
}

function methodRow(rows: Array<Record<string, unknown>>, methodId: string): Record<string, unknown> | undefined {
  return rows.find(row => row.id === `agent:${AGENT}:auth-method:${methodId}`);
}

function statusOf(rows: Array<Record<string, unknown>>): string | undefined {
  for (const row of rows) {
    const status = row.status as { text?: unknown } | undefined;
    if (status !== undefined && typeof status.text === "string") return status.text;
  }
  return undefined;
}

function hasAuthIntro(rows: Array<Record<string, unknown>>): boolean {
  return labels(rows).includes("Authentication required");
}

function hasLiveRows(rows: Array<Record<string, unknown>>): boolean {
  return rows.some(row => row.type === "session" && row.source === "live");
}

/** Discovery never produces a chat/auth-* frame, a chat card or a chat view
 * activation: only the `agents` family may change. */
function authOrChatFrames(frames: UploadFrame[]): UploadFrame[] {
  return frames.filter(frame => {
    const t = typeof frame.t === "string" ? frame.t : "";
    return t === "view" || t.startsWith("chat/") || t.startsWith("auth");
  });
}

function authenticateMarkers(lines: string[]): string[] {
  return lines.filter(line => line.startsWith("authenticate "));
}

function listMarkers(lines: string[]): string[] {
  return lines.filter(line => line.startsWith("session-list"));
}

type SignInFixture = { server: UploadServer; client: UploadClient };

async function launched(root: string, extraEnv: Record<string, string> = {}): Promise<SignInFixture> {
  const server = await startUploadServer({
    agentScript: HISTORY_AGENT,
    root,
    env: {
      HISTORY_MARKER: join(root, "upload-marker.log"),
      HISTORY_CAPS: "list,load,resume",
      HISTORY_SESSIONS: "3",
      HISTORY_PAGE: "2",
      HISTORY_AUTH: "required",
      ...extraEnv,
    },
  });
  const chatClient = await server.connect();
  const { chatId } = await server.launch(chatClient);
  await server.waitForMarker(lines => lines.includes("initialize"), "chat initialize");
  await server.waitForChatReady(chatId);
  const client = await server.connect();
  await server.bindFresh(client);
  return { server, client };
}

async function expandParked(server: UploadServer, client: UploadClient): Promise<number> {
  const from = client.frames.length;
  client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
  await client.waitFor(
    frame => frame.t === "agents" && hasAuthIntro(rowsOf(frame)),
    "auth-parked expansion",
    from,
    30_000,
  );
  return from;
}

async function withFixture(
  name: string,
  body: (fixture: SignInFixture, root: string) => Promise<void>,
  extraEnv: Record<string, string> = {},
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), `acp-agents-signin-${name}-`));
  let server: UploadServer | undefined;
  try {
    const fixture = await launched(root, extraEnv);
    server = fixture.server;
    await body(fixture, root);
  } finally {
    await server?.dispose().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
}

describe("serverAgentsSignIn: per-operation discovery sign-in (57-06)", function () {
  this.timeout(180_000);

  it("shows one row per advertised method with terminal guidance and no env value", async () => {
    await withFixture("rows", async ({ server, client }) => {
      const from = await expandParked(server, client);
      const rows = rowsOfLast(client);
      assert.deepEqual(labels(rows).slice(0, 3), ["Authentication required", "Agent login", "Terminal login"]);

      const agent = methodRow(rows, "agent-login");
      assert.ok(agent !== undefined);
      assert.equal(agent!.methodId, "agent-login");
      assert.equal(agent!.commandHint, "schaltpult.treeAuthenticate");

      const terminal = methodRow(rows, "terminal-login");
      assert.ok(terminal !== undefined);
      assert.equal(terminal!.methodId, undefined, "a terminal row never carries a method id");
      assert.equal(terminal!.commandHint, undefined, "a terminal row is inert");
      const tooltip = String(terminal!.tooltip);
      assert.ok(tooltip.includes("historyAgent.ts --login"), "literal executable plus method args");
      assert.ok(tooltip.includes(server.project.canonicalDir), "working directory");
      assert.ok(tooltip.includes(TERMINAL_ENV_NAME), "environment variable NAMES only");
      assert.equal(tooltip.includes(TERMINAL_SECRET), false, "no environment value in the tooltip");
      assert.equal(JSON.stringify(client.frames).includes(TERMINAL_SECRET), false, "no env value in any frame");
      assert.equal(authOrChatFrames(client.frames.slice(from)).length, 0, "no chat card or auth frame for discovery");
    });
  });

  it("shows the intro alone when the agent advertises no sign-in methods", async () => {
    await withFixture("no-methods", async ({ server, client }) => {
      await expandParked(server, client);
      const rows = rowsOfLast(client);
      assert.deepEqual(labels(rows), ["Authentication required"]);
      assert.equal(rows.some(row => row.methodId !== undefined), false);
    }, { HISTORY_AUTH_METHODS: "none" });
  });

  it("an agent-type click authenticates once on the same child and retries exactly one page", async () => {
    await withFixture("success", async ({ server, client }) => {
      await expandParked(server, client);
      const linesBefore = await server.markerLines();
      assert.equal(authenticateMarkers(linesBefore).length, 0, "no method is chosen without a click");
      const discoveryPid = pidsOf(linesBefore).at(-1)!;
      const pidsBefore = pidsOf(linesBefore).length;
      const listBefore = listMarkers(linesBefore).length;

      const from = client.frames.length;
      client.send({ command: "agents/authenticate", projectId: server.project.projectId, agentName: AGENT, methodId: "agent-login" });
      await client.waitFor(
        frame => frame.t === "agents" && hasLiveRows(rowsOf(frame)),
        "live rows after the single retry",
        from,
        30_000,
      );
      const linesAfter = await server.markerLines();
      assert.deepEqual(authenticateMarkers(linesAfter), ["authenticate agent-login"]);
      assert.equal(listMarkers(linesAfter).length, listBefore + 1, "exactly one extra page on the same connection");
      assert.equal(pidsOf(linesAfter).length, pidsBefore, "no respawn for the retry");
      assert.equal(pidsOf(linesAfter).at(-1), discoveryPid);
      assert.deepEqual(
        rowsOfLast(client).filter(row => row.type === "session").map(row => row.source),
        ["live", "live"],
      );
      assert.equal(authOrChatFrames(client.frames.slice(from)).length, 0);
    });
  });

  it("refuses terminal, unknown, missing, collapsed and operation-less sign-ins without a request", async () => {
    await withFixture("refusals", async ({ server, client }) => {
      await expandParked(server, client);
      const projectId = server.project.projectId;
      const pidsBefore = pidsOf(await server.markerLines()).length;

      const attempts: Array<{ label: string; envelope: Record<string, unknown> }> = [
        { label: "terminal method", envelope: { command: "agents/authenticate", projectId, agentName: AGENT, methodId: "terminal-login" } },
        { label: "unknown method", envelope: { command: "agents/authenticate", projectId, agentName: AGENT, methodId: "not-a-method" } },
        { label: "missing methodId", envelope: { command: "agents/authenticate", projectId, agentName: AGENT } },
        { label: "operation-less agent", envelope: { command: "agents/authenticate", projectId, agentName: "demo-agent", methodId: "agent-login" } },
      ];
      for (const attempt of attempts) {
        const from = client.frames.length;
        client.send(attempt.envelope);
        const answered = await client.waitFor(
          frame => frame.t === "agents",
          `answered ${attempt.label}`,
          from,
          10_000,
        );
        assert.ok(rowsOf(answered).length > 0);
      }

      // Collapse the agent, then a click is stale.
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      await client.waitFor(
        frame => frame.t === "agents" && !hasAuthIntro(rowsOf(frame)),
        "collapsed",
        client.frames.length,
        10_000,
      );
      const collapsedFrom = client.frames.length;
      client.send({ command: "agents/authenticate", projectId, agentName: AGENT, methodId: "agent-login" });
      await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame)) !== undefined,
        "answered collapsed sign-in",
        collapsedFrom,
        10_000,
      );

      const lines = await server.markerLines();
      assert.equal(authenticateMarkers(lines).length, 0, "no refusal reaches the agent");
      assert.ok(pidsOf(lines).length <= pidsBefore, "no refusal spawns");
    });
  });

  it("one tab's sign-in never answers another tab's parked operation", async () => {
    await withFixture("tabs", async ({ server, client }) => {
      const projectId = server.project.projectId;
      const b = await server.connect();
      await server.bindFresh(b);
      await expandParked(server, client);
      const bFrom = b.frames.length;
      b.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      await b.waitFor(frame => frame.t === "agents" && hasAuthIntro(rowsOf(frame)), "tab B parked", bFrom, 30_000);
      const linesBefore = await server.markerLines();
      const discoveryPids = pidsOf(linesBefore).slice(1);
      assert.equal(discoveryPids.length, 2, "each tab holds its own parked operation");

      const aFrom = client.frames.length;
      client.send({ command: "agents/authenticate", projectId, agentName: AGENT, methodId: "agent-login" });
      await client.waitFor(frame => frame.t === "agents" && hasLiveRows(rowsOf(frame)), "tab A lists", aFrom, 30_000);
      await delay(500);
      assert.equal(hasAuthIntro(rowsOfLast(b)), true, "tab B stays parked until it chooses");
      assert.equal(hasLiveRows(rowsOfLast(b)), false);
      assert.equal(authenticateMarkers(await server.markerLines()).length, 1);

      const bAuthFrom = b.frames.length;
      b.send({ command: "agents/authenticate", projectId, agentName: AGENT, methodId: "agent-login" });
      await b.waitFor(frame => frame.t === "agents" && hasLiveRows(rowsOf(frame)), "tab B lists", bAuthFrom, 30_000);
      assert.equal(authenticateMarkers(await server.markerLines()).length, 2, "one authenticate per tab");
    });
  });

  it("collapsing during sign-in releases the child and drops the late result", async () => {
    await withFixture("collapse-race", async ({ server, client }) => {
      const projectId = server.project.projectId;
      await expandParked(server, client);
      const discoveryPid = pidsOf(await server.markerLines()).at(-1)!;

      client.send({ command: "agents/authenticate", projectId, agentName: AGENT, methodId: "agent-login" });
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      const collapsedFrom = client.frames.length;
      await client.waitFor(
        frame => frame.t === "agents" && !hasAuthIntro(rowsOf(frame)),
        "collapsed",
        collapsedFrom,
        10_000,
      );
      const settled = JSON.stringify(rowsOfLast(client));
      await waitForPidExit(discoveryPid);
      await delay(1_500);
      assert.equal(JSON.stringify(rowsOfLast(client)), settled, "no late row or status after the collapse");
      assert.equal(hasLiveRows(rowsOfLast(client)), false);
    }, { HISTORY_AUTH_DELAY_MS: "1500" });
  });

  it("refreshing during sign-in starts a new parked operation and drops the old result", async () => {
    await withFixture("refresh-race", async ({ server, client }) => {
      const projectId = server.project.projectId;
      await expandParked(server, client);
      const oldPid = pidsOf(await server.markerLines()).at(-1)!;

      client.send({ command: "agents/authenticate", projectId, agentName: AGENT, methodId: "agent-login" });
      client.send({ command: "agents/refresh", projectId, agentName: AGENT });
      const refreshedFrom = client.frames.length;
      await client.waitFor(
        frame => frame.t === "agents" && hasAuthIntro(rowsOf(frame)),
        "the refreshed operation parks again",
        refreshedFrom,
        30_000,
      );
      await server.waitForMarker(lines => pidsOf(lines).length >= 3, "a second discovery child");
      await waitForPidExit(oldPid);
      assert.equal(pidsOf(await server.markerLines()).length, 3, "the old child is gone, the new one is parked");
      await delay(1_500);
      assert.equal(hasLiveRows(rowsOfLast(client)), false, "the dropped result never lands");
      assert.equal(hasAuthIntro(rowsOfLast(client)), true);
    }, { HISTORY_AUTH_DELAY_MS: "1500" });
  });

  it("a duplicate click while a sign-in is in flight sends one request and answers the second", async () => {
    await withFixture("duplicate-click", async ({ server, client }) => {
      const projectId = server.project.projectId;
      await expandParked(server, client);
      client.send({ command: "agents/authenticate", projectId, agentName: AGENT, methodId: "agent-login" });
      await server.waitForMarker(lines => authenticateMarkers(lines).length === 1, "the first request reached the agent");
      const secondFrom = client.frames.length;
      client.send({ command: "agents/authenticate", projectId, agentName: AGENT, methodId: "agent-login" });
      const answered = await client.waitFor(
        frame => frame.t === "agents",
        "the duplicate click is answered",
        secondFrom,
        10_000,
      );
      assert.ok(rowsOf(answered).length > 0);
      await delay(2_000);
      assert.equal(authenticateMarkers(await server.markerLines()).length, 1, "one authenticate request in total");
      assert.equal(pidsOf(await server.markerLines()).length, 2, "no extra child");
    }, { HISTORY_AUTH_DELAY_MS: "1500" });
  });

  it("an agent definition change while parked refuses the click and retires the operation", async () => {
    await withFixture("stale-agent-definition", async ({ server, client }) => {
      const projectId = server.project.projectId;
      await expandParked(server, client);
      const runtime = server.runtime.server.projects.get(projectId)!;
      const entry = runtime.catalog().find(candidate => candidate.name === AGENT)!;
      const discoveryPid = pidsOf(await server.markerLines()).at(-1)!;

      const saveFrom = client.frames.length;
      client.send({
        command: "configuration/agent-definition-save",
        projectId,
        scope: "project",
        name: AGENT,
        agentDefinition: {
          command: entry.agentDefinition.command,
          args: [...(entry.agentDefinition.args ?? []), "--changed"],
          ...(entry.agentDefinition.env !== undefined ? { env: { ...entry.agentDefinition.env } } : {}),
          displayName: "Upload Agent",
        },
        expectedRevision: null,
      });
      await client.waitFor(frame => frame.t === "configuration/effective", "saved agent definition", saveFrom, 10_000);

      const clickFrom = client.frames.length;
      client.send({ command: "agents/authenticate", projectId, agentName: AGENT, methodId: "agent-login" });
      await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame)) === STALE_STATUS,
        "stale sign-in status",
        clickFrom,
        10_000,
      );
      assert.equal(authenticateMarkers(await server.markerLines()).length, 0, "nothing is sent for a stale operation");
      await waitForPidExit(discoveryPid);
    });
  });

  it("a failed authenticate shows the sign-in failure status and keeps the operation parked", async () => {
    await withFixture("failure", async ({ server, client }) => {
      const projectId = server.project.projectId;
      await expandParked(server, client);
      const pidsBefore = pidsOf(await server.markerLines()).length;

      const from = client.frames.length;
      client.send({ command: "agents/authenticate", projectId, agentName: AGENT, methodId: "agent-login" });
      const failed = await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame)) === FAILED_STATUS,
        "sign-in failure status",
        from,
        10_000,
      );
      const rows = rowsOf(failed);
      assert.ok(methodRow(rows, "agent-login")?.status !== undefined, "the failure lands on the method row");
      assert.equal(hasAuthIntro(rows), true, "the operation stays parked for another choice");
      assert.equal(pidsOf(await server.markerLines()).length, pidsBefore, "no respawn after a failure");
      assert.equal(hasLiveRows(rowsOfLast(client)), false);
    }, { HISTORY_AUTH_FAIL: "1" });
  });
});
