// 57-05 (HIST-02): buildAgentsSnapshot assembles the browser snapshot purely
// from host facts. The placeholder "history is unavailable in the browser yet"
// row no longer exists; the shared session-tree model decides every state.
import assert from "node:assert/strict";
import type { AgentsRowView } from "../src/agentsView/contract.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { SessionCapabilityRecord } from "../src/discovery/capabilityCache.js";
import type { HistoryEntry } from "../src/chat/historyStore.js";
import type { ListingSlot } from "../src/host/historyDiscoveryCoordinator.js";
import { CONSENT_LOCAL_CODE_WARNING, CONSENT_NPX_NOTE } from "../src/discovery/consent.js";
import { BROWSER_AGENTS_ACTIONS, buildAgentsSnapshot, toSessionTreeAuthMethods, type BuildAgentsSnapshotInput } from "../src/server/agentsListing.js";

const catalog: CatalogEntry[] = [
  { name: "claude", agentDefinition: { command: "claude", args: ["--acp"], displayName: "Claude" } },
  { name: "gemma", agentDefinition: { command: "gemma" } },
];
const CWD = "/work/project";
const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

function entry(agentName: string, sessionId: string): HistoryEntry {
  return {
    agentName,
    cwd: CWD,
    sessionId,
    title: `Saved ${sessionId}`,
    createdAt: NOW - 86_400_000,
    lastActiveAt: NOW - 3_600_000,
  };
}

function input(overrides: Partial<BuildAgentsSnapshotInput> = {}): BuildAgentsSnapshotInput {
  return {
    catalog,
    historyCwd: CWD,
    capabilities: {},
    entries: [],
    openSessions: [],
    consented: {},
    listings: {},
    refreshing: {},
    refreshable: new Set<string>(),
    expanded: new Set<string>(),
    focusedRowId: null,
    permittedActions: BROWSER_AGENTS_ACTIONS,
    now: NOW,
    ...overrides,
  };
}

function sessionRows(snapshot: { rows: readonly AgentsRowView[] }): AgentsRowView[] {
  return snapshot.rows.filter(row => row.type === "session");
}

function hintRows(snapshot: { rows: readonly AgentsRowView[] }): AgentsRowView[] {
  return snapshot.rows.filter(row => row.type === "hint");
}

describe("buildAgentsSnapshot (browser host projection, 57-05)", () => {
  it("advertises exactly the ten documented browser actions", () => {
    assert.deepEqual(
      [...BROWSER_AGENTS_ACTIONS],
      ["toggle-expand", "refresh", "copy-session-id", "forget-session", "load-more", "open-session", "consent", "authenticate", "retry", "add"],
    );
    const snapshot = buildAgentsSnapshot(input());
    assert.deepEqual(snapshot.permittedActions, [...BROWSER_AGENTS_ACTIONS]);
  });

  it("agent rows are chipped with the definition's scope, and unchipped without one", () => {
    const snapshot = buildAgentsSnapshot(input({
      catalog: [
        { ...catalog[0]!, scope: "project" },
        { ...catalog[1]!, scope: "global" },
        { name: "plain", agentDefinition: { command: "plain" } },
      ],
    }));
    const chips = snapshot.rows.filter(row => row.type === "agent").map(row => [row.agentName, row.scopeLabel]);
    assert.deepEqual(chips, [["claude", "This project"], ["gemma", "Global"], ["plain", undefined]]);
  });

  it("an unconsented cold agent asks for permission instead of showing a dead end", () => {
    const snapshot = buildAgentsSnapshot(input({ expanded: new Set(["gemma"]) }));
    assert.deepEqual(sessionRows(snapshot), []);
    const hints = hintRows(snapshot);
    assert.equal(hints.length, 1);
    assert.equal(hints[0]!.label, "Grant access…");
    assert.equal(hints[0]!.commandHint, "schaltpult.grantAgentAccess");
    assert.equal(hints[0]!.confirm?.kind, "consent");
  });

  it("a consented cold agent shows the cold body and no session rows", () => {
    const snapshot = buildAgentsSnapshot(input({ expanded: new Set(["gemma"]), consented: { gemma: true } }));
    assert.deepEqual(sessionRows(snapshot), []);
    const hints = hintRows(snapshot);
    assert.equal(hints.length, 1);
    assert.equal(hints[0]!.label, "No history yet");
    assert.equal(hints[0]!.commandHint, undefined);
  });

  it("an expired-consent agent shows its local rows plus the consent leaf", () => {
    const capabilities: Record<string, SessionCapabilityRecord> = {
      claude: { sessionList: true, loadSession: true, sessionResume: false },
    };
    const snapshot = buildAgentsSnapshot(input({
      capabilities,
      entries: [entry("claude", "local-1")],
      expanded: new Set(["claude"]),
    }));
    const sessions = sessionRows(snapshot);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]!.source, "local");
    assert.equal(sessions[0]!.sessionId, "local-1");
    assert.equal(hintRows(snapshot).some(row => row.label === "Grant access…"), true);
  });

  it("a live listing shows agent-listed rows and one load-more leaf", () => {
    const capabilities: Record<string, SessionCapabilityRecord> = {
      claude: { sessionList: true, loadSession: true, sessionResume: false },
    };
    const listing: ListingSlot = {
      cwd: CWD,
      generation: 1,
      launchIdentity: "claude\0--acp",
      state: {
        status: "rows",
        rows: [
          { sessionId: "remote-1", cwd: CWD, title: "Remote one", lastActiveAt: NOW - 60_000 },
          { sessionId: "remote-2", cwd: CWD, title: "Remote two", lastActiveAt: NOW - 120_000 },
        ],
        nextCursor: "page-2",
        error: undefined,
        loadingMore: false,
      },
    };
    const snapshot = buildAgentsSnapshot(input({
      capabilities,
      entries: [entry("claude", "local-1")],
      consented: { claude: true },
      listings: { claude: listing },
      expanded: new Set(["claude"]),
    }));
    const sessions = sessionRows(snapshot);
    assert.deepEqual(sessions.map(row => row.sessionId), ["remote-1", "remote-2"]);
    assert.ok(sessions.every(row => row.source === "live"), "agent-listed rows are exclusive");
    const leaf = snapshot.rows.find(row => row.type === "load-more");
    assert.ok(leaf !== undefined);
    assert.equal(leaf!.label, "Load more…");
  });

  it("the consent block carries both shipped warnings only for an npx agent definition", () => {
    const npxCatalog: CatalogEntry[] = [
      { name: "npx-agent", agentDefinition: { command: "npx", args: ["some-package", "--stdio"] } },
      { name: "claude", agentDefinition: { command: "claude", args: ["--acp"] } },
    ];
    const capabilities: Record<string, SessionCapabilityRecord> = {
      "npx-agent": { sessionList: true, loadSession: false, sessionResume: false },
      claude: { sessionList: true, loadSession: false, sessionResume: false },
    };
    const snapshot = buildAgentsSnapshot(input({
      catalog: npxCatalog,
      capabilities,
      expanded: new Set(["npx-agent", "claude"]),
    }));
    const npxRow = snapshot.rows.find(row => row.id === "agent:npx-agent:consent");
    const plainRow = snapshot.rows.find(row => row.id === "agent:claude:consent");
    assert.ok(npxRow?.confirm !== undefined);
    assert.ok(plainRow?.confirm !== undefined);
    assert.deepEqual(npxRow!.confirm!.notes, [CONSENT_LOCAL_CODE_WARNING, CONSENT_NPX_NOTE]);
    assert.deepEqual(plainRow!.confirm!.notes, [CONSENT_LOCAL_CODE_WARNING]);
    assert.equal(npxRow!.confirm!.prompt, "Allow this agent to list its saved sessions?");
    assert.equal(npxRow!.confirm!.confirmLabel, "Grant discovery access");
    assert.equal(npxRow!.confirm!.cancelLabel, "Cancel grant");
  });

  it("the consent block states the literal argv, hides env, and revisions follow the args", () => {
    const envSecret = "ENV_SECRET";
    const envValue = "super-secret-value";
    const base: CatalogEntry = {
      name: "claude",
      agentDefinition: { command: "claude", args: ["--acp", "one"], env: { [envSecret]: envValue } },
    };
    const capabilities: Record<string, SessionCapabilityRecord> = {
      claude: { sessionList: true, loadSession: false, sessionResume: false },
    };
    const first = buildAgentsSnapshot(input({
      catalog: [base],
      capabilities,
      expanded: new Set(["claude"]),
    }));
    const changed = buildAgentsSnapshot(input({
      catalog: [{ name: "claude", agentDefinition: { command: "claude", args: ["--acp", "two"] } }],
      capabilities,
      expanded: new Set(["claude"]),
    }));
    const envChanged = buildAgentsSnapshot(input({
      catalog: [{ name: "claude", agentDefinition: { command: "claude", args: ["--acp", "one"], env: { [envSecret]: `${envValue}-rotated` } } }],
      capabilities,
      expanded: new Set(["claude"]),
    }));
    const before = first.rows.find(row => row.id === "agent:claude:consent")!.confirm!;
    const after = changed.rows.find(row => row.id === "agent:claude:consent")!.confirm!;
    const afterEnv = envChanged.rows.find(row => row.id === "agent:claude:consent")!.confirm!;
    assert.deepEqual(before.facts.map(fact => [fact.label, fact.value]), [
      ["Runs", "claude --acp one"],
      ["Working directory", CWD],
    ]);
    assert.equal(before.facts[0]!.value.includes('"'), false, "no quoting or escaping");
    const serialized = JSON.stringify(before);
    assert.equal(serialized.includes(envSecret), false, "no environment name");
    assert.equal(serialized.includes(envValue), false, "no environment value");
    assert.notEqual(before.revision, after.revision, "the revision follows the agentDefinition");
    assert.notEqual(before.revision, afterEnv.revision, "the revision follows an env-only change");
    assert.equal(JSON.stringify(afterEnv).includes(envSecret), false, "an env change still hides the env name");
    assert.notEqual(before.revision, "claude --acp one", "the revision is not the agentDefinition text");
  });

  it("an advertised sign-in method feed keeps env names only and never a value", () => {
    const methods = toSessionTreeAuthMethods([
      { id: "agent-login", name: "Agent login", type: "agent" },
      {
        id: "terminal-login",
        name: "Terminal login",
        type: "terminal",
        args: ["--login"],
        env: { ENV_SECRET: "super-secret-value", OTHER_NAME: "other-value" },
      },
    ]);
    assert.ok(methods !== undefined);
    const terminal = methods!.find(method => method.id === "terminal-login")!;
    assert.deepEqual(terminal.envNames, ["ENV_SECRET", "OTHER_NAME"]);
    assert.deepEqual(terminal.args, ["--login"]);
    const serialized = JSON.stringify(methods);
    assert.equal(serialized.includes("super-secret-value"), false, "no env value is copied");
    assert.equal(serialized.includes("other-value"), false);
    assert.equal(toSessionTreeAuthMethods([]), undefined);
  });
});
