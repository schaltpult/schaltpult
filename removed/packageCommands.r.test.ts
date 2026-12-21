// Extracted from ./packageCommands.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// CROSS-01 (plan 02-05 Task 2): the core-six palette commands — static
// package.json contract (ids + titles) and the registration contract via the
// compiled extension with a controlled `vscode` import.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";

const pkg = JSON.parse(
  readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"),
) as {
   contributes: {
     commands: { command: string; title: string; commandPalette?: boolean; icon?: string }[];
     views: Record<string, { id: string; type: string }[]>;
     menus: Record<string, { command: string; when?: string; group?: string }[]>;
   };
 };

const CORE_SIX = [
  "schaltpult.connectToAgent",
  "schaltpult.newConversation",
  "schaltpult.switchChat",
  "schaltpult.cancelCurrentTurn",
  "schaltpult.stopChat",
  "schaltpult.openChatPanel",
] as const;

function commandIds(): Map<string, string> {
  const map = new Map<string, string>();
  for (const c of pkg.contributes.commands) map.set(c.command, c.title);
  return map;
}

describe("package command contract (CROSS-01)", () => {
  it("declares the core six ids with non-empty titles", () => {
    const ids = commandIds();
    for (const id of CORE_SIX) {
      const title = ids.get(id);
      assert.ok(title, `${id} must be contributed in package.json`);
      assert.ok(title.trim().length > 0, `${id} must have a non-empty title`);
    }
  });

  it("registers schaltpult.loadMoreSessions + schaltpult.refreshSessions per §4.1 (06-03)", () => {
    const ids = commandIds();
    assert.equal(ids.get("schaltpult.loadMoreSessions"), "Schaltpult: Load More Sessions");
    assert.equal(ids.get("schaltpult.refreshSessions"), "Schaltpult: Refresh Sessions");
  });

  it("13-04: Add Agent keeps its $(add) icon but drops the navigation group (D13-01)", () => {
    const byId = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
    assert.equal(byId.get("schaltpult.addAgent")?.icon, "$(add)");
    assert.ok(!("icon" in (byId.get("schaltpult.chooseHistoryFolder") ?? {})), "Choose History Folder stays icon-less");

    const rows = pkg.contributes.menus["view/title"].filter((m) => m.command === "schaltpult.addAgent");
    assert.equal(rows.length, 1, "exactly one schaltpult.addAgent view/title row");
    assert.match(rows[0].when ?? "", /view == schaltpult-sessions/);
    assert.ok(!("group" in rows[0]), "schaltpult.addAgent must have NO group (overflow item)");
  });

  it("13-04: New conversation is navigation@1 with $(comment-discussion)", () => {
    const byId = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
    assert.equal(byId.get("schaltpult.newConversation")?.icon, "$(comment-discussion)");

    const title = pkg.contributes.menus["view/title"];
    const newConv = title.filter((m) => m.command === "schaltpult.newConversation");
    assert.equal(newConv.length, 1, "exactly one schaltpult.newConversation view/title row");
    assert.match(newConv[0].when ?? "", /view == schaltpult-sessions/);
    assert.equal((newConv[0] as { group?: string }).group, "navigation@1");
  });
});

// --- self-contained VS Code stub + compiled-extension loader ----------------

function createVscodeStub(behavior?: {
  warningAnswer?: string;
  openDialogResult?: { fsPath: string }[] | undefined;
  /** 57-03: the clipboard write rejects (denied permission). */
  copyRejects?: boolean;
}) {
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  const warnings: { message: string; buttons: string[] }[] = [];
  const infos: string[] = [];
  const errors: string[] = [];
  const executedCommands: { command: string; args: unknown[] }[] = [];
  const store = new Map<string, unknown>();
  const vscodeApi: Record<string, unknown> = {
  EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    ConfigurationTarget: { Global: 1 },
    workspace: {
      registerTextDocumentContentProvider: () => ({ dispose: () => undefined }),
      isTrusted: true,
      workspaceFolders: undefined,
      getConfiguration: () => ({
        get: () => undefined,
        update: async () => undefined,
      }),
      onDidChangeConfiguration: () => ({ dispose: () => undefined }),
      onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
    },
    env: {
      createTelemetryLogger: () => ({ logUsage: () => undefined, logError: () => undefined }),
      clipboard: {
        writeText: async () => {
          if (behavior?.copyRejects === true) throw new Error("clipboard denied");
        },
      },
    },
    window: {
      createOutputChannel: () => ({
        appendLine: () => undefined,
        show: () => undefined,
        dispose: () => undefined,
      }),
      showWarningMessage: async (message: string, ...buttons: string[]) => {
        warnings.push({ message, buttons });
        return behavior?.warningAnswer;
      },
      showInformationMessage: async (message: string) => {
        infos.push(message);
        return undefined;
      },
      showErrorMessage: async (message: string) => {
        errors.push(message);
        return undefined;
      },
      showWorkspaceFolderPick: async () => undefined,
      showOpenDialog: async () => behavior?.openDialogResult,
      onDidCloseTerminal: () => ({ dispose: () => undefined }),
      registerWebviewViewProvider: () => ({ dispose: () => undefined }),
      createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }),
    },
    commands: {
      registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => {
        commands.set(id, cb);
        return { dispose: () => undefined };
      },
      executeCommand: async (command: string, ...args: unknown[]) => {
        executedCommands.push({ command, args });
      },
    },
  };
  const context = {
    subscriptions: [] as unknown[],
    extension: { id: "schaltpult-dev.schaltpult", packageJSON: { version: "0.0.0-test" } },
    workspaceState: {
      get: (key: string) => store.get(key),
      update: async (key: string, value: unknown) => void store.set(key, value),
    },
  };
  return { vscodeApi, context, commands, warnings, infos, errors, executedCommands, store };
}

type ExtensionModule = { activate(context: unknown): void; deactivate?(): unknown };

function loadCompiledExtension(
  behavior?: Parameters<typeof createVscodeStub>[0],
  preState?: Record<string, unknown>,
) {
  const stub = createVscodeStub(behavior);
  if (preState) for (const [k, v] of Object.entries(preState)) stub.store.set(k, v);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Module = require("node:module") as { _load: (...args: unknown[]) => unknown };
  const origLoad = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === "vscode") return stub.vscodeApi;
    return origLoad.apply(this, [request, ...rest]);
  } as typeof Module._load;
  try {
    const extPath = require.resolve("../src/extension.js");
    const panelPath = require.resolve("../src/vscode/panel.js");
    delete require.cache[extPath as keyof typeof require.cache];
    delete require.cache[panelPath as keyof typeof require.cache];
    const ext = require(extPath) as ExtensionModule;
    ext.activate(stub.context);
    return { ...stub, ext };
  } finally {
    Module._load = origLoad;
  }
}

describe("command registration contract (CROSS-01)", () => {

  // --- 06-04 (HIST-06): Forget Session / Choose History Folder handlers ---

  const SEEDED_HISTORY = {
    version: 1,
    entries: [{
      agentName: "nobs", cwd: "/ws/project", sessionId: "s1", title: "My chat",
      createdAt: 1, lastActiveAt: 2,
    }],
  };
  const LOCAL_ROW = {
    type: "session", contextValue: "acpSession.local",
    agentName: "nobs", cwd: "/ws/project", sessionId: "s1", label: "My chat",
  };

  it("Forget: local row + Forget → verbatim copy, entry removed, no toast", async () => {
    const loaded = loadCompiledExtension({ warningAnswer: "Forget" }, { "schaltpult.history": SEEDED_HISTORY });
    const forget = loaded.commands.get("schaltpult.forgetSession")!;
    await forget(LOCAL_ROW);
    assert.equal(loaded.warnings.length, 1, "exactly one confirmation, no success toast");
    assert.deepEqual(loaded.infos, [], "a successful forget says nothing");
    assert.equal(loaded.warnings[0]!.message,
      "Forget 'My chat' from local history? The agent's own record is not deleted.");
    assert.deepEqual(loaded.warnings[0]!.buttons, ["Forget", "Cancel"]);
    await loaded.ext.deactivate?.(); // flushes the debounced history write
    const history = loaded.store.get("schaltpult.history") as { entries: unknown[] };
    assert.equal(history.entries.length, 0, "the local entry is gone");
  });
});
