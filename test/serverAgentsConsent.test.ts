// 57-06 (HIST-02/04): the inline, chat-free discovery consent over the real
// WebSocket channel and a real stdio ACP agent. Task 1 is the tracer: the
// consent leaf carries one inline block (exact argv, cwd, shipped warnings and
// an opaque revision); sending that revision grants the durable exact agent definition
// and starts this tab's listing, and no frame is a view, consent surface or
// chat/auth frame. Task 2 adds the safety cases: superseded/foreign revisions,
// an undurable write, an idempotent regrant, the cross-tab effect and the
// reconcile release.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONSENT_LOCAL_CODE_WARNING } from "../src/discovery/consent.js";
import { pidsOf } from "./support/serverWaits.js";
import { startUploadServer, type UploadFrame, type UploadClient, type UploadServer } from "./support/uploadServerHarness.js";
import { delay } from "./support/ticks.js";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const AGENT = "smoke";

const CONSENT_PROMPT = "Allow this agent to list its saved sessions?";
const CONFIRM_LABEL = "Grant discovery access";
const CANCEL_LABEL = "Cancel grant";
const SUPERSEDED_STATUS = "The agent's command changed. Review it again before granting.";
const FAILED_STATUS = "Discovery access could not be saved. Try again.";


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

function sessionRows(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return rows.filter(row => row.type === "session");
}

function consentRow(rows: Array<Record<string, unknown>>): Record<string, unknown> | undefined {
  return rows.find(row => row.id === `agent:${AGENT}:consent`);
}

function confirmOf(row: Record<string, unknown>): Record<string, unknown> {
  const confirm = row.confirm as Record<string, unknown> | undefined;
  assert.ok(confirm !== undefined, "the consent row carries an inline confirmation");
  return confirm;
}

function revisionOf(rows: Array<Record<string, unknown>>): string {
  const row = consentRow(rows);
  assert.ok(row !== undefined, "the consent row exists");
  const revision = confirmOf(row!).revision;
  assert.equal(typeof revision, "string");
  return revision as string;
}

function statusOf(rows: Array<Record<string, unknown>>): string | undefined {
  for (const row of rows) {
    const status = row.status as { text?: unknown } | undefined;
    if (status !== undefined && typeof status.text === "string") return status.text;
  }
  return undefined;
}

/** Frames that would prove a chat consent card, a chat surface or an auth
 * frame was produced for discovery. */
function chatOrConsentFrames(frames: UploadFrame[]): UploadFrame[] {
  return frames.filter(frame => {
    const t = typeof frame.t === "string" ? frame.t : "";
    return t === "view" || t.startsWith("chat/") || t.startsWith("auth") || t === "consent";
  });
}

async function consentFileText(root: string): Promise<string | undefined> {
  try {
    return await readFile(join(root, "state", "consent.json"), "utf8");
  } catch {
    return undefined;
  }
}

type Fixture = { server: UploadServer; client: UploadClient };

/** A launched chat establishes the capability record and the exact agent definition
 * grant; the returned client is a fresh, bound browser tab. */
async function launched(root: string): Promise<Fixture> {
  const server = await startUploadServer({
    agentScript: HISTORY_AGENT,
    root,
    env: {
      HISTORY_MARKER: join(root, "upload-marker.log"),
      HISTORY_CAPS: "list,load,resume",
      HISTORY_SESSIONS: "3",
      HISTORY_PAGE: "2",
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

function consentTarget(fixture: Fixture) {
  const runtime = fixture.server.runtime.server.projects.get(fixture.server.project.projectId)!;
  const entry = runtime.catalog().find(candidate => candidate.name === AGENT)!;
  return { runtime, entry };
}

describe("serverAgentsConsent: inline durable discovery consent (57-06)", function () {
  this.timeout(180_000);

  it("the inline block shows the exact argv and grants durably before the tab's listing starts", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-consent-"));
    let server: UploadServer | undefined;
    try {
      const fixture = await launched(root);
      server = fixture.server;
      const { client } = fixture;
      const { runtime, entry } = consentTarget(fixture);
      // Revoke the launch-time grant: the agent can list but is not consented.
      runtime.consent.revoke(AGENT, entry.agentDefinition);
      await runtime.consent.flush();
      runtime.stores().history.upsert({
        agentName: AGENT,
        cwd: server.project.canonicalDir,
        sessionId: "local-1",
        title: "Local one",
      });

      const projectId = server.project.projectId;
      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      const expanded = await client.waitFor(
        frame => frame.t === "agents" && consentRow(rowsOf(frame)) !== undefined,
        "consent block",
        from,
        10_000,
      );
      const rows = rowsOf(expanded);
      const localRows = sessionRows(rows);
      assert.equal(localRows.length, 1, "the local row stays visible before the consent leaf");
      assert.equal(localRows[0]!.source, "local");
      assert.equal(rows[rows.length - 1]!.id, `agent:${AGENT}:consent`, "exactly one trailing consent row");

      const confirm = confirmOf(consentRow(rows)!);
      assert.equal(confirm.kind, "consent");
      assert.equal(confirm.prompt, CONSENT_PROMPT);
      assert.equal(confirm.confirmLabel, CONFIRM_LABEL);
      assert.equal(confirm.cancelLabel, CANCEL_LABEL);
      const facts = confirm.facts as Array<{ label: string; value: string; mono?: boolean }>;
      assert.deepEqual(facts.map(fact => fact.label), ["Runs", "Working directory"]);
      assert.equal(facts[0]!.value, [entry.agentDefinition.command, ...(entry.agentDefinition.args ?? [])].join(" "));
      assert.equal(facts[0]!.mono, true);
      assert.equal(facts[1]!.value, server.project.canonicalDir);
      assert.equal(facts[1]!.mono, true);
      assert.deepEqual(confirm.notes, [CONSENT_LOCAL_CODE_WARNING]);
      assert.equal(typeof confirm.revision, "string");
      assert.equal((confirm.revision as string).length, 43, "an opaque base64url sha256 revision");

      assert.equal(pidsOf(await server.markerLines()).length, 1, "opening the block spawns nothing");
      assert.equal(chatOrConsentFrames(client.frames.slice(from)).length, 0, "no chat card, consent surface or auth frame");

      const grantFrom = client.frames.length;
      client.send({ command: "agents/consent", projectId, agentName: AGENT, revision: confirm.revision });
      const live = await client.waitFor(
        frame => frame.t === "agents"
          && sessionRows(rowsOf(frame)).some(row => row.source === "live"),
        "live listing after the grant",
        grantFrom,
        30_000,
      );
      assert.ok(consentRow(rowsOf(live)) === undefined, "the consent leaf is gone once granted");
      assert.equal(runtime.consent.has(AGENT, entry.agentDefinition), true);

      await server.waitForMarker(lines => lines.some(line => line.startsWith("session-list")), "first live page");
      const durable = await consentFileText(root);
      assert.ok(durable !== undefined && durable.includes(AGENT), "the grant is on disk before the first list");
      assert.equal(pidsOf(await server.markerLines()).length, 2, "exactly one discovery child");
      assert.equal(chatOrConsentFrames(client.frames.slice(from)).length, 0);
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("an agent definition change between display and grant refuses the old revision and accepts the new one", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-consent-superseded-"));
    let server: UploadServer | undefined;
    try {
      const fixture = await launched(root);
      server = fixture.server;
      const { client } = fixture;
      const { runtime, entry } = consentTarget(fixture);
      runtime.consent.revoke(AGENT, entry.agentDefinition);
      await runtime.consent.flush();

      const projectId = server.project.projectId;
      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      const expanded = await client.waitFor(
        frame => frame.t === "agents" && consentRow(rowsOf(frame)) !== undefined,
        "consent block",
        from,
        10_000,
      );
      const oldRevision = revisionOf(rowsOf(expanded));
      const fileBefore = await consentFileText(root);
      const pidsBefore = pidsOf(await server.markerLines()).length;

      // The real configuration command rewrites the project agent definition.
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

      const staleFrom = client.frames.length;
      client.send({ command: "agents/consent", projectId, agentName: AGENT, revision: oldRevision });
      const refused = await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame)) === SUPERSEDED_STATUS,
        "superseded status",
        staleFrom,
        10_000,
      );
      assert.equal(runtime.consent.has(AGENT, runtime.catalog().find(c => c.name === AGENT)!.agentDefinition), false);
      assert.equal(pidsOf(await server.markerLines()).length, pidsBefore, "a stale grant spawns nothing");
      assert.equal(await consentFileText(root), fileBefore, "a stale grant writes no consent");

      const refreshed = rowsOf(refused);
      const newRevision = revisionOf(refreshed);
      assert.notEqual(newRevision, oldRevision, "the refreshed block carries the current revision");
      const facts = confirmOf(consentRow(refreshed)!).facts as Array<{ label: string; value: string }>;
      assert.ok(facts[0]!.value.endsWith("--changed"), "the refreshed block states the new argv");

      const grantFrom = client.frames.length;
      client.send({ command: "agents/consent", projectId, agentName: AGENT, revision: newRevision });
      await client.waitFor(
        frame => frame.t === "agents" && sessionRows(rowsOf(frame)).some(row => row.source === "live"),
        "live rows for the new agent definition",
        grantFrom,
        30_000,
      );
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a missing or foreign revision is refused and grants nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-consent-refuse-"));
    let server: UploadServer | undefined;
    try {
      const fixture = await launched(root);
      server = fixture.server;
      const { client } = fixture;
      const { runtime, entry } = consentTarget(fixture);
      runtime.consent.revoke(AGENT, entry.agentDefinition);
      await runtime.consent.flush();

      const projectId = server.project.projectId;
      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      await client.waitFor(
        frame => frame.t === "agents" && consentRow(rowsOf(frame)) !== undefined,
        "consent block",
        from,
        10_000,
      );
      const pidsBefore = pidsOf(await server.markerLines()).length;
      const fileBefore = await consentFileText(root);

      const missingFrom = client.frames.length;
      client.send({ command: "agents/consent", projectId, agentName: AGENT });
      await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame)) !== undefined,
        "answered refusal without a revision",
        missingFrom,
        10_000,
      );

      const foreignFrom = client.frames.length;
      client.send({ command: "agents/consent", projectId, agentName: AGENT, revision: "A".repeat(43) });
      await client.waitFor(
        frame => frame.t === "agents" && statusOf(rowsOf(frame)) === SUPERSEDED_STATUS,
        "superseded status for a foreign revision",
        foreignFrom,
        10_000,
      );

      assert.equal(runtime.consent.has(AGENT, entry.agentDefinition), false);
      assert.equal(pidsOf(await server.markerLines()).length, pidsBefore, "no refused grant spawns");
      assert.equal(await consentFileText(root), fileBefore, "no refused grant writes consent");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("an undurable grant starts nothing and withdraws the in-memory grant", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-consent-undurable-"));
    let server: UploadServer | undefined;
    try {
      const fixture = await launched(root);
      server = fixture.server;
      const { client } = fixture;
      const { runtime, entry } = consentTarget(fixture);
      runtime.consent.revoke(AGENT, entry.agentDefinition);
      await runtime.consent.flush();

      const projectId = server.project.projectId;
      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      const expanded = await client.waitFor(
        frame => frame.t === "agents" && consentRow(rowsOf(frame)) !== undefined,
        "consent block",
        from,
        10_000,
      );
      const revision = revisionOf(rowsOf(expanded));
      const pidsBefore = pidsOf(await server.markerLines()).length;

      const flush = runtime.consent.flush;
      runtime.consent.flush = () => Promise.reject(new Error("disk full"));
      try {
        const failedFrom = client.frames.length;
        client.send({ command: "agents/consent", projectId, agentName: AGENT, revision });
        const failed = await client.waitFor(
          frame => frame.t === "agents" && statusOf(rowsOf(frame)) === FAILED_STATUS,
          "consent failed status",
          failedFrom,
          10_000,
        );
        assert.ok(consentRow(rowsOf(failed)) !== undefined, "the block stays for a retry");
        assert.equal(runtime.consent.has(AGENT, entry.agentDefinition), false, "the failed grant is withdrawn");
        assert.equal(pidsOf(await server.markerLines()).length, pidsBefore, "a failed grant starts nothing");
      } finally {
        runtime.consent.flush = flush;
      }

      const retryFrom = client.frames.length;
      client.send({ command: "agents/consent", projectId, agentName: AGENT, revision });
      await client.waitFor(
        frame => frame.t === "agents" && sessionRows(rowsOf(frame)).some(row => row.source === "live"),
        "live rows after the restored flush",
        retryFrom,
        30_000,
      );
      assert.equal(runtime.consent.has(AGENT, entry.agentDefinition), true);
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a repeated grant with the same revision starts no second operation", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-consent-idempotent-"));
    let server: UploadServer | undefined;
    try {
      const fixture = await launched(root);
      server = fixture.server;
      const { client } = fixture;
      const { runtime, entry } = consentTarget(fixture);
      runtime.consent.revoke(AGENT, entry.agentDefinition);
      await runtime.consent.flush();

      const projectId = server.project.projectId;
      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      const expanded = await client.waitFor(
        frame => frame.t === "agents" && consentRow(rowsOf(frame)) !== undefined,
        "consent block",
        from,
        10_000,
      );
      const revision = revisionOf(rowsOf(expanded));

      const grantFrom = client.frames.length;
      client.send({ command: "agents/consent", projectId, agentName: AGENT, revision });
      await client.waitFor(
        frame => frame.t === "agents" && sessionRows(rowsOf(frame)).some(row => row.source === "live"),
        "live rows after the first grant",
        grantFrom,
        30_000,
      );
      const pidsAfterFirst = pidsOf(await server.markerLines()).length;
      const fileAfterFirst = await consentFileText(root);

      client.send({ command: "agents/consent", projectId, agentName: AGENT, revision });
      await delay(750);
      assert.equal(pidsOf(await server.markerLines()).length, pidsAfterFirst, "no second discovery child");
      assert.equal(await consentFileText(root), fileAfterFirst, "consent.json is unchanged");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a grant in one tab reaches another expanded tab only, never a collapsed one", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-consent-tabs-"));
    let server: UploadServer | undefined;
    try {
      const fixture = await launched(root);
      server = fixture.server;
      const { runtime, entry } = consentTarget(fixture);
      runtime.consent.revoke(AGENT, entry.agentDefinition);
      await runtime.consent.flush();

      const projectId = server.project.projectId;
      const tabs = [fixture.client, await server.connect(), await server.connect()];
      const [a, b] = tabs as [UploadClient, UploadClient, UploadClient];
      await server.bindFresh(b);
      await server.bindFresh(tabs[2]!);
      const c = tabs[2]!;

      for (const [index, client] of [a, b].entries()) {
        const from = client.frames.length;
        client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
        await client.waitFor(
          frame => frame.t === "agents" && consentRow(rowsOf(frame)) !== undefined,
          `tab ${index} consent block`,
          from,
          10_000,
        );
      }
      assert.equal(pidsOf(await server.markerLines()).length, 1, "two consent-tier tabs spawn nothing");
      const cRowsBefore = c.frames.filter(frame => frame.t === "agents").map(rowsOf).at(-1);
      const revision = revisionOf(
        a.frames.filter(frame => frame.t === "agents").map(rowsOf).at(-1)!,
      );

      const aFrom = a.frames.length;
      const bFrom = b.frames.length;
      sendConsent(a, projectId, revision);
      await a.waitFor(
        frame => frame.t === "agents" && sessionRows(rowsOf(frame)).some(row => row.source === "live"),
        "tab A live rows",
        aFrom,
        30_000,
      );
      await b.waitFor(
        frame => frame.t === "agents" && sessionRows(rowsOf(frame)).some(row => row.source === "live"),
        "tab B live rows from the shared grant",
        bFrom,
        30_000,
      );
      assert.equal(pidsOf(await server.markerLines()).length, 3, "a chat child plus one per expanded tab");

      await delay(300);
      const cRowsAfter = c.frames.filter(frame => frame.t === "agents").map(rowsOf).at(-1);
      // The grant is a project fact, so tab C's live-action fact flips too; the
      // listing rows are what must not appear.
      assert.deepEqual(
        sessionRows(cRowsAfter ?? []),
        sessionRows(cRowsBefore ?? []),
        "a tab that never expanded sees no listing rows",
      );
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("revoking consent releases the tab's operation and falls back to the consent row", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-agents-consent-revoke-"));
    let server: UploadServer | undefined;
    try {
      // Consent is present from the launch, so the expansion starts a listing.
      const fixture = await launched(root);
      server = fixture.server;
      const { client } = fixture;
      const { runtime, entry } = consentTarget(fixture);
      const projectId = server.project.projectId;

      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
      await client.waitFor(
        frame => frame.t === "agents" && sessionRows(rowsOf(frame)).some(row => row.source === "live"),
        "live rows",
        from,
        30_000,
      );
      const discoveryPid = pidsOf(await server.markerLines()).at(-1)!;

      runtime.consent.revoke(AGENT, entry.agentDefinition);
      await runtime.consent.flush();
      // Consent has no command yet in this plan; a project fact change is the
      // same reconcile trigger another tab's revoke will use.
      const reconcileFrom = client.frames.length;
      runtime.stores().recorder.onSessionNew(AGENT, server.project.canonicalDir, "local-after-revoke", "Kept locally");
      const reconciled = await client.waitFor(
        frame => frame.t === "agents" && consentRow(rowsOf(frame)) !== undefined,
        "consent row after the revoke reconcile",
        reconcileFrom,
        10_000,
      );
      const localAfter = sessionRows(rowsOf(reconciled));
      assert.ok(localAfter.length > 0, "the local row survives the revoke");
      assert.equal(localAfter.every(row => row.source === "local"), true);
      await waitForPidExit(discoveryPid);
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});

function sendConsent(client: UploadClient, projectId: string, revision: string): void {
  client.send({ command: "agents/consent", projectId, agentName: AGENT, revision });
}
