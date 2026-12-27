// Deleting a session at its agent: against a real child, the outcome says what
// is known; every client asks twice before anything is sent.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { projectAgentsSnapshot } from "../src/agentsView/projection.js";
import { createCapabilityCache } from "../src/discovery/capabilityCache.js";
import { createDiscoveryConnector } from "../src/discovery/discoveryConnection.js";
import { createSessionDeletion, type SessionDeletionDeps, type SessionDeletionOutcome } from "../src/discovery/sessionDeletion.js";
import { spawnAgent } from "../src/connection/spawn.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import { deleteSession } from "../src/host/historyCommands.js";
import { deletionProblem, deletionQuestions, SESSION_DELETION_COPY } from "../src/presentation/sessionDeletionCopy.js";
import type { SessionTreeState } from "../src/sessionTree/model.js";
import type { AgentsRowView } from "../src/agentsView/contract.js";
import type { TuiClient } from "../src/tui/client.js";
import { historyPage } from "../src/tui/agentRows.js";
import { createTheme } from "../src/tui/theme.js";
import { isAuthIntent } from "../src/util/errors.js";
import { noopLog } from "../src/util/log.js";
import type { ClientCommand } from "../src/wire/clientCommands.js";

const AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const REQUEST = { agentName: "demo", cwd: process.cwd(), sessionId: "s-1" };

async function withAgent(
  env: Record<string, string>,
  use: (tools: { deletion: ReturnType<typeof createSessionDeletion>; run(): Promise<SessionDeletionOutcome>; marks(): Promise<string[]>; spawned: SpawnedAgent[] }) => Promise<void>,
  overrides: Partial<SessionDeletionDeps> = {},
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "acp-delete-"));
  const marker = join(root, "marker.log");
  const spawned: SpawnedAgent[] = [];
  const definition = { command: process.execPath, args: [AGENT], env: { HISTORY_MARKER: marker, HISTORY_CAPS: "delete", ...env } };
  const deletion = createSessionDeletion({
    isTrusted: () => true,
    hasConsent: () => true,
    spawnAgent: (candidate, cwd) => {
      const process = spawnAgent(candidate, cwd);
      spawned.push(process);
      return process;
    },
    connect: createDiscoveryConnector({
      channels: { bindDiscoveryTraffic: () => undefined } as never,
      clientVersion: "0",
      log: noopLog,
      logLine: () => {},
    }),
    initialize: (_name, peer) => peer.initialize(),
    isAuthIntent,
    log: noopLog,
    ...overrides,
  });
  try {
    await use({
      deletion, spawned,
      run: () => deletion.run(REQUEST, definition),
      marks: async () => (await readFile(marker, "utf8").catch(() => "")).split("\n").filter(line => line.startsWith("session-delete")),
    });
  } finally {
    await deletion.dispose();
    await rm(root, { recursive: true, force: true });
  }
}

describe("sessionDeletion against a real agent", function () {
  this.timeout(60_000);

  it("deletes once, joins a second call, and leaves no process", async () => {
    await withAgent({ HISTORY_DELETE_DELAY_MS: "100" }, async ({ run, marks, deletion, spawned }) => {
      assert.deepEqual(await Promise.all([run(), run()]), [{ status: "deleted" }, { status: "deleted" }]);
      assert.deepEqual(await marks(), ["session-delete s-1"]);
      await deletion.dispose();
      assert.equal(spawned.length, 1);
      await spawned[0]!.exited;
    });
  });

  it("counts an unknown session as deleted", async () => {
    await withAgent({ HISTORY_DELETE: "gone" }, async ({ run }) => assert.deepEqual(await run(), { status: "deleted" }));
  });

  it("says that a refused deletion did not happen", async () => {
    await withAgent({ HISTORY_DELETE: "error" }, async ({ run }) => {
      const outcome = await run();
      assert.equal(outcome.status, "failed");
      assert.match(deletionProblem(outcome) ?? "", /was not deleted.*the disk is full/);
    });
  });

  it("does not claim either result when the agent ends or never answers", async () => {
    await withAgent({ HISTORY_DELETE: "exit" }, async ({ run }) => assert.equal((await run()).status, "unconfirmed"));
    await withAgent({ HISTORY_DELETE: "hang" }, async ({ run, marks }) => {
      const outcome = await run();
      assert.equal(outcome.status, "unconfirmed");
      assert.match(deletionProblem(outcome) ?? "", /did not confirm/);
      assert.equal((await marks()).length, 1);
    }, { answerTimeoutMs: 200 });
  });

  it("sends nothing without the capability, and starts nothing without consent", async () => {
    await withAgent({ HISTORY_CAPS: "list" }, async ({ run, marks }) => {
      assert.deepEqual(await run(), { status: "unsupported" });
      assert.deepEqual(await marks(), []);
    });
    await withAgent({}, async ({ run, spawned }) => {
      assert.deepEqual(await run(), { status: "not-allowed" });
      assert.equal(spawned.length, 0);
    }, { hasConsent: () => false });
  });

  it("reports an agent that cannot start", async () => {
    await withAgent({}, async ({ deletion }) => {
      const outcome = await deletion.run(REQUEST, { command: "/nonexistent/agent" });
      assert.equal(outcome.status, "failed");
    });
  });

  it("ends a running deletion when the host shuts down", async () => {
    await withAgent({ HISTORY_DELETE: "hang" }, async ({ run, deletion, marks }) => {
      const running = run();
      while ((await marks()).length === 0) await new Promise(resolve => setTimeout(resolve, 20));
      await deletion.dispose();
      assert.equal((await running).status, "unconfirmed");
      assert.deepEqual(await run(), { status: "not-allowed" });
    });
  });
});

describe("sessionDeletion: what the agent's error proves", () => {
  async function answer(error: RequestError): Promise<SessionDeletionOutcome> {
    const deletion = createSessionDeletion({
      isTrusted: () => true,
      hasConsent: () => true,
      spawnAgent: () => {
        let exit!: () => void;
        const exited = new Promise<void>(resolve => { exit = resolve; });
        return { child: {}, mechanism: "posix", exited, kill: async () => exit(), forceKill: () => exit(), onStderrLine: () => {}, onCrash: () => {} } as never;
      },
      connect: () => ({ peer: { deleteSession: async () => { throw error; } }, close: () => {} }) as never,
      initialize: async () => ({ protocolVersion: 1, capabilities: { sessionDelete: true } }) as never,
      isAuthIntent,
      log: noopLog,
    });
    try {
      return await deletion.run(REQUEST, { command: "mock", args: [], protocol: "v1" });
    } finally {
      await deletion.dispose();
    }
  }

  it("asks for sign-in when the login session has expired", async () => {
    assert.deepEqual(await answer(new RequestError(-32000, "Your login session has expired. Please log in again.")), { status: "auth-required" });
  });

  it("does not take prose about an expired or closed session for a deletion", async () => {
    for (const message of ["upstream session expired", "cannot delete: session was closed uncleanly, lock held"]) {
      assert.deepEqual(await answer(new RequestError(-32603, message)), { status: "failed", detail: message });
    }
  });

  it("counts -32002 as deleted, but not for another session", async () => {
    const notFound = (data?: unknown) => new RequestError(-32002, "Resource not found", data);
    assert.deepEqual(await answer(notFound()), { status: "deleted" });
    assert.deepEqual(await answer(notFound({ sessionId: REQUEST.sessionId })), { status: "deleted" });
    assert.equal((await answer(notFound({ sessionId: "s-2" }))).status, "failed");
  });
});

function state(overrides: Partial<SessionTreeState> = {}): SessionTreeState {
  return {
    agents: [{ name: "demo", displayName: "Demo" }],
    historyCwd: "/ws",
    capabilities: { demo: { sessionList: true, loadSession: true, sessionResume: false, sessionDelete: true } },
    entries: [], openSessions: [], consented: { demo: true }, refreshing: {}, now: 0,
    listings: { demo: { cwd: "/ws", generation: 1, launchIdentity: "x", state: {
      status: "rows", rows: [{ sessionId: "s-1", cwd: "/ws", title: "Fix build", lastActiveAt: undefined }], nextCursor: null, error: undefined, loadingMore: false,
    } } },
    ...overrides,
  };
}
const sessionRow = (tree: SessionTreeState): AgentsRowView =>
  projectAgentsSnapshot({ state: tree, expandedAgents: new Set(["demo"]), focusedRowId: null }).rows.find(row => row.type === "session")!;

describe("sessionDeletion: when it is offered", () => {
  const ref = { agentName: "demo", cwd: "/ws", sessionId: "s-1" };

  it("offers two different questions that name the session and the agent", () => {
    const [first, second] = sessionRow(state()).deletion!;
    assert.equal(first.prompt, "Delete 'Fix build' at Demo?");
    assert.equal(second.prompt, "Really delete 'Fix build'? This cannot be undone.");
    assert.notEqual(first.confirmLabel, second.confirmLabel);
  });

  it("does not offer it without the capability or for an open chat", () => {
    assert.equal(sessionRow(state({ capabilities: { demo: { sessionList: true, loadSession: true, sessionResume: false } } })).deletion, undefined);
    assert.equal(sessionRow(state({ openSessions: [ref] })).deletion, undefined);
  });

  it("marks a running deletion and keeps the row from being opened", () => {
    const row = sessionRow(state({ deleting: [ref] }));
    assert.equal(row.deletion, undefined);
    assert.equal(row.openable, false);
    assert.equal(row.status?.text, SESSION_DELETION_COPY.running);
  });

  it("remembers the capability across a restart", () => {
    const stored = new Map<string, unknown>();
    const memento = { get: (key: string) => stored.get(key), update: (key: string, value: unknown) => { stored.set(key, value); } };
    createCapabilityCache(memento).update("demo", { sessionList: true, loadSession: false, sessionResume: false, sessionDelete: true });
    assert.equal(createCapabilityCache(memento).get("demo")?.sessionDelete, true);
  });
});

describe("sessionDeletion: the VS Code action", () => {
  const ref = { agentName: "demo", cwd: "/ws", sessionId: "s-1" };
  const row = { ...sessionRow(state()) };
  async function act(options: { row?: AgentsRowView; open?: boolean; outcome?: SessionDeletionOutcome }) {
    const calls: string[] = [];
    const deleting = new Set<typeof ref>();
    const forgets = (what: string) => ({ forget: (...session: string[]) => { calls.push(`forget ${what} ${session.join(" ")}`); } });
    const result = await deleteSession({
      ref,
      deleting,
      row: options.row,
      isOpen: () => options.open === true,
      run: async () => { calls.push("run"); return options.outcome ?? { status: "deleted" }; },
      kept: { historyAndUnsent: forgets("history"), prompts: forgets("prompts") },
      changed: () => { calls.push(`changed, deleting=${deleting.size}`); },
    });
    return { calls, result };
  }

  it("drops the local record only after the agent deleted the session", async () => {
    assert.deepEqual(await act({ row }), {
      calls: ["changed, deleting=1", "run", "forget history demo /ws s-1", "forget prompts demo /ws s-1", "changed, deleting=0"],
      result: { ok: true, reason: "applied" },
    });
    const failed = await act({ row, outcome: { status: "unconfirmed", detail: "x" } });
    assert.deepEqual(failed.calls, ["changed, deleting=1", "run", "changed, deleting=0"]);
    assert.equal(!failed.result.ok && "failure" in failed.result && failed.result.failure.code, "history.delete-failed");
  });

  it("refuses a session that is open or no longer listed", async () => {
    const { deletion: _deletion, ...without } = row;
    const open = await act({ row: without, open: true });
    assert.deepEqual(open.calls, []);
    assert.deepEqual(open.result, { ok: false, failure: { code: "history.delete-refused", params: { reason: SESSION_DELETION_COPY.open } } });
    assert.deepEqual((await act({})).calls, []);
  });
});

describe("sessionDeletion: the terminal client", () => {
  it("asks twice with 'keep' first, and sends only after the second answer", () => {
    const sent: unknown[] = [];
    let closed = 0;
    const row: AgentsRowView = {
      id: "session:demo", type: "session", level: 2, label: "Fix build", agentName: "demo", cwd: "/ws", sessionId: "s-1",
      deletion: deletionQuestions({ label: "Fix build", agent: "Demo", sessionId: "s-1" }),
    };
    const client = {
      project: { projectId: "p", canonicalDir: "/ws" },
      history: () => ({ rows: [row] }),
      agentProjects: { list: () => [] },
      projectCommand: (command: ClientCommand) => { sent.push(command); },
    } as unknown as TuiClient;
    const page = historyPage(client, createTheme({}), { close: () => { closed += 1; }, copy: () => {}, newChat: () => {}, startChat: () => {} } as never);
    const entry = page.entries()[0]!.menu!().entries().find(candidate => candidate.id === "delete")!;
    const dialog = entry.ask!();
    const choices = () => dialog().rows.filter(candidate => candidate.kind === "choice");
    const firstKey = dialog().key;
    assert.deepEqual(choices().map(choice => choice.label), ["Keep session", "Continue…"]);
    choices()[1]!.run();
    assert.deepEqual([sent, closed], [[], 0], "the first answer only asks again");
    assert.notEqual(dialog().key, firstKey, "a new question selects 'keep' again");
    assert.deepEqual(choices().map(choice => choice.label), ["Keep session", "Delete for good"]);
    choices()[1]!.run();
    assert.equal(closed, 1);
    assert.deepEqual(sent, [{ command: "agents/delete-session", agentName: "demo", cwd: "/ws", sessionId: "s-1" }]);
  });
});
