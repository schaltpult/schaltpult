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

// --- 06.2-13 (B13): row-only palette exclusion + unknown-input safety -----

const PALETTE_HIDDEN = [
  "schaltpult.copySessionId",
  "schaltpult.forgetSession",
  "schaltpult.loadMoreSessions",
  "schaltpult.editAgent",
  "schaltpult.overview.newConversation",
  "schaltpult.overview.findConversation",
  "schaltpult.debugAgentsConfig",
] as const;
const PALETTE_VISIBLE = [
  "schaltpult.chooseHistoryFolder",
  "schaltpult.refreshSessions",
  "schaltpult.newConversation",
  "schaltpult.addAgent",
  "schaltpult.overview.nextInput",
] as const;
const INTERNAL_ROW = ["schaltpult.openSession", "schaltpult.treeAuthenticate", "schaltpult.grantAgentAccess"] as const;

describe("B13 package commands: row-only palette exclusion and unknown-input safety", () => {
  it("hides view-only commands with menus.commandPalette when: false", () => {
    const byId = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
    const palette = pkg.contributes.menus.commandPalette ?? [];
    for (const id of PALETTE_HIDDEN) {
      const command = byId.get(id);
      assert.ok(command, `${id} command remains contributed`);
      assert.ok(!("commandPalette" in command!), `${id} does not use the ineffective commandPalette key`);
      const entries = palette.filter((m) => m.command === id);
      assert.equal(entries.length, 1, `${id} has one commandPalette entry`);
      assert.equal(entries[0]!.when, "false", `${id} is hidden from the palette`);
    }
  });

  it("keeps the visible commands out of the hidden palette set", () => {
    const byId = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
    const palette = pkg.contributes.menus.commandPalette ?? [];
    for (const id of PALETTE_VISIBLE) {
      assert.ok(byId.get(id), `${id} command remains contributed`);
      assert.ok(!("commandPalette" in byId.get(id)!), `${id} does not carry the ineffective key`);
      assert.ok(
        !palette.some((m) => m.command === id && m.when === "false"),
        `${id} stays palette-visible`,
      );
    }
  });

  it("keeps the two conditional commandPalette entries", () => {
    const palette = pkg.contributes.menus.commandPalette ?? [];
    assert.equal(palette.find((m) => m.command === "schaltpult.openChatInEditor")?.when, "!schaltpult.chatInEditor");
    assert.equal(palette.find((m) => m.command === "schaltpult.moveChatToSidebar")?.when, "schaltpult.chatInEditor");
  });

  it("never contributes the internal open/auth/grant row commands at all", () => {
    const ids = new Set(pkg.contributes.commands.map((c) => c.command));
    for (const id of INTERNAL_ROW) {
      assert.ok(!ids.has(id), `${id} must not be contributed (internal row command)`);
    }
  });
});

describe("package command contract (CROSS-01)", () => {

  it("contributes exactly the core six plus the pre-existing, Phase 3, 05-04 and 06 commands", () => {
    // 06.3-06: the overview view-title seeds are contributed ahead of their
    // handlers (implementations land in plan 08).
    const expected = new Set<string>([...CORE_SIX, "schaltpult.showLog", "schaltpult.showTraffic", "schaltpult.about", "schaltpult.openSettings", "schaltpult.addAgent", "schaltpult.removeAgent", "schaltpult.editAgent", "schaltpult.debugAgentsConfig", "schaltpult.setAgentMode", "schaltpult.setAgentModel", "schaltpult.chooseHistoryFolder", "schaltpult.copySessionId", "schaltpult.forgetSession", "schaltpult.loadMoreSessions", "schaltpult.refreshSessions", "schaltpult.overview.newConversation", "schaltpult.overview.findConversation", "schaltpult.overview.nextInput", "schaltpult.resetAll", "schaltpult.openChatInEditor", "schaltpult.moveChatToSidebar"]);
    const actual = new Set(pkg.contributes.commands.map((c) => c.command));
    assert.deepEqual([...actual].sort(), [...expected].sort());
  });

  it("declares the schaltpult-sessions webview ABOVE schaltpult.chat.view in the schaltpult container (D-01, 13-01)", () => {
    const views = pkg.contributes.views.schaltpult;
    assert.ok(Array.isArray(views) && views.length >= 2);
    assert.equal(views[0].id, "schaltpult-sessions");
    assert.equal(views[0].type, "webview");
    assert.ok(
      views.findIndex((v) => v.id === "schaltpult-sessions")
        < views.findIndex((v) => v.id === "schaltpult.chat.view"),
      "agents webview above the chat webview",
    );
  });

  it("13-04: schaltpult-sessions has ZERO view/item/context rows (D13-05, AV-01)", () => {
    const menu = pkg.contributes.menus["view/item/context"] ?? [];
    assert.equal(
      menu.filter((m) => /acpAgent|acpSession\.(local|live)/.test(m.when ?? "")).length,
      0,
      "no item/context rows may reference acpAgent or acpSession viewItems",
    );
  });

  it("13-04: Refresh Sessions sits on the view title (06-04 successor)", () => {
    const title = pkg.contributes.menus["view/title"];
    assert.ok(Array.isArray(title), "view/title menu contributed");
    const refresh = (title as { command: string; when?: string }[]).find((m) => m.command === "schaltpult.refreshSessions");
    assert.ok(refresh, "Refresh Sessions on the schaltpult-sessions title");
    assert.match(refresh!.when ?? "", /view == schaltpult-sessions/);
  });

  it("13-04: exactly two navigation view/title rows for schaltpult-sessions — newConversation@1 + refreshSessions@2 with $(refresh) (AV-02, D13-03)", () => {
    const title = pkg.contributes.menus["view/title"].filter((m) => m.when === "view == schaltpult-sessions");
    const nav = title.filter((m) => (m.group ?? "").startsWith("navigation"));
    assert.equal(nav.length, 2, "exactly two navigation-group rows");
    assert.ok(nav.some((m) => m.command === "schaltpult.newConversation" && m.group === "navigation@1"));
    assert.ok(nav.some((m) => m.command === "schaltpult.refreshSessions" && m.group === "navigation@2"));

    const byId = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
    assert.equal(byId.get("schaltpult.refreshSessions")?.icon, "$(refresh)");
    // D13-04: ids and palette visibility unchanged for the five header commands.
    for (const id of ["schaltpult.addAgent", "schaltpult.newConversation", "schaltpult.chooseHistoryFolder", "schaltpult.refreshSessions"]) {
      const hidden = (pkg.contributes.menus.commandPalette ?? []).some((m) => m.command === id && m.when === "false");
      assert.equal(hidden, false, `${id} stays palette-visible`);
    }
  });

  it("places Schaltpult: Debug Agents Config in the schaltpult-sessions overflow", () => {
    const byId = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
    assert.equal(byId.get("schaltpult.debugAgentsConfig")?.title, "Schaltpult: Debug Agents Config");
    const rows = pkg.contributes.menus["view/title"].filter((m) => m.command === "schaltpult.debugAgentsConfig");
    assert.equal(rows.length, 1, "exactly one schaltpult.debugAgentsConfig view/title row");
    assert.equal(rows[0]!.when, "view == schaltpult-sessions");
    assert.equal(rows[0]!.group, "1_schaltpult", "a non-navigation group places the item in the '...' overflow");
  });

  it("opens the stock Settings editor filtered to this extension", async () => {
    const byId = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
    assert.equal(byId.get("schaltpult.openSettings")?.title, "Schaltpult: Settings");

    const rows = pkg.contributes.menus["view/title"].filter((m) => m.command === "schaltpult.openSettings");
    assert.equal(rows.length, 1, "exactly one schaltpult.openSettings view/title row");
    assert.equal(rows[0]!.when, "view == schaltpult-sessions");
    assert.equal(rows[0]!.group, "1_schaltpult", "a non-navigation group places the item in the '...' overflow");

    const loaded = loadCompiledExtension();
    await loaded.commands.get("schaltpult.openSettings")!();
    assert.deepEqual(
      loaded.executedCommands.filter((entry) => entry.command === "workbench.action.openSettings"),
      [{ command: "workbench.action.openSettings", args: ["@ext:schaltpult-dev.schaltpult"] }],
    );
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
      registerFileSystemProvider: () => ({ dispose: () => undefined }),
      onDidCloseTextDocument: () => ({ dispose: () => undefined }),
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
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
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
    const panelSurfacePath = require.resolve("../src/vscode/panelSurface.js");
    delete require.cache[panelSurfacePath as keyof typeof require.cache];
    const panelCommandsPath = require.resolve("../src/vscode/panelCommands.js");
    delete require.cache[panelCommandsPath as keyof typeof require.cache];
    const ext = require(extPath) as ExtensionModule;
    ext.activate(stub.context);
    return { ...stub, ext };
  } finally {
    Module._load = origLoad;
  }
}

describe("command registration contract (CROSS-01)", () => {
  it("activate() registers the core six palette commands", () => {
    const { commands } = loadCompiledExtension();
    for (const id of CORE_SIX) {
      assert.ok(commands.has(id), `activate() must registerCommand(${id})`);
      assert.strictEqual(typeof commands.get(id), "function");
    }
  });

  it("activate() registers the 06-01 tree commands", () => {
    const { commands } = loadCompiledExtension();
    for (const id of ["schaltpult.chooseHistoryFolder", "schaltpult.copySessionId", "schaltpult.forgetSession", "schaltpult.openSession", "schaltpult.loadMoreSessions", "schaltpult.refreshSessions", "schaltpult.grantAgentAccess", "schaltpult.treeAuthenticate", "schaltpult.editAgent"]) {
      assert.ok(commands.has(id), `activate() must registerCommand(${id})`);
    }
  });

  it("activate() registers the 05-04 option setters (UI-08 §4.1, CROSS-01)", () => {
    const { commands } = loadCompiledExtension();
    for (const id of ["schaltpult.setAgentMode", "schaltpult.setAgentModel"]) {
      assert.ok(commands.has(id), `activate() must registerCommand(${id})`);
      assert.strictEqual(typeof commands.get(id), "function");
    }
  });

  // --- 06-04 (HIST-06): Forget Session / Choose History Folder handlers ---

  const SEEDED_HISTORY = {
    version: 1,
    entries: [{
      agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", title: "My chat",
      createdAt: 1, lastActiveAt: 2,
    }],
  };
  const LOCAL_ROW = {
    type: "session", contextValue: "acpSession.local",
    agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", label: "My chat",
  };

  it("Forget: live row never offered; local row + Cancel → no store change", async () => {
    const loaded = loadCompiledExtension({ warningAnswer: "Cancel" }, { "schaltpult.history": SEEDED_HISTORY });
    const forget = loaded.commands.get("schaltpult.forgetSession")!;
    await forget({ ...LOCAL_ROW, contextValue: "acpSession.live" });
    assert.deepEqual(loaded.infos, [
      "Only sessions stored in local history can be forgotten; live-listed sessions are managed by the agent.",
    ]);
    assert.equal(loaded.warnings.length, 0, "no confirmation for a live row");

    await forget(LOCAL_ROW);
    assert.equal(loaded.infos.length, 1, "a cancelled forget says nothing more");
    assert.equal(loaded.warnings.length, 1);
    await loaded.ext.deactivate?.();
    const history = loaded.store.get("schaltpult.history") as { entries: unknown[] } | undefined;
    assert.equal(history!.entries.length, 1, "cancel never changes the store");
  });

  it("Choose History Folder: native picker → chosen dir wins; dismissal → cancelled", async () => {
    const chosen = loadCompiledExtension({ openDialogResult: [{ fsPath: "/chosen/history" }] });
    const pick = chosen.commands.get("schaltpult.chooseHistoryFolder")! as () => Promise<{ ok: boolean; reason?: string; dir?: string }>;
    assert.deepEqual(await pick(), { ok: true, reason: "applied", dir: "/chosen/history" });

    const dismissed = loadCompiledExtension({ openDialogResult: undefined });
    const pick2 = dismissed.commands.get("schaltpult.chooseHistoryFolder")! as () => Promise<{ ok: boolean; reason?: string }>;
    assert.deepEqual(await pick2(), { ok: false, reason: "cancelled" });
  });
});

describe("B13 history command handlers: unknown-input matrix (registered handlers)", () => {
  const SEEDED = {
    version: 1,
    entries: [{
      agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", title: "My chat",
      createdAt: 1, lastActiveAt: 2,
    }],
  };
  const LOCAL_ROW = {
    type: "session", contextValue: "acpSession.local",
    agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1", label: "My chat",
  };

  function seededLoaded(warningAnswer?: string) {
    return loadCompiledExtension({ warningAnswer }, { "schaltpult.history": SEEDED });
  }

  it("Forget: undefined/null/malformed inputs are invalid — never a confirmation, never a store change", async () => {
    const loaded = seededLoaded("Forget"); // would confirm if asked
    const forget = loaded.commands.get("schaltpult.forgetSession")!;
    const inputs: unknown[] = [
      undefined, null, "row", 42, {}, { sessionId: "s1" },
      { contextValue: "acpSession.local", agentName: 7, cwd: "/ws/project", sessionId: "s1" },
      { contextValue: "acpSession.local", agentName: "demo-agent", cwd: 9, sessionId: "s1" },
      { contextValue: "acpSession.local", agentName: "demo-agent", cwd: "/ws/project", sessionId: {} },
      { contextValue: "other", agentName: "demo-agent", cwd: "/ws/project", sessionId: "s1" },
    ];
    for (const input of inputs) {
      await forget(input);
    }
    assert.equal(loaded.warnings.length, 0, "no confirmation dialog for any unknown input");
    assert.equal(loaded.infos.length, inputs.length, "every invalid invocation explains itself");
    for (const text of loaded.infos) {
      assert.equal(
        text,
        "Forget Session needs a local history row: select a session under an agent in the Agents view and use its context menu.",
      );
    }
    await loaded.ext.deactivate?.();
    const history = loaded.store.get("schaltpult.history") as { entries: unknown[] };
    assert.equal(history.entries.length, 1, "store untouched by unknown inputs");
  });

  it("Forget: a live-listed row is invalid with a live-specific explanation; no delete or close effect", async () => {
    const loaded = seededLoaded("Forget");
    const forget = loaded.commands.get("schaltpult.forgetSession")!;
    await forget({ ...LOCAL_ROW, contextValue: "acpSession.live" });
    assert.equal(loaded.warnings.length, 0);
    assert.ok(loaded.infos.some((m) => /live/i.test(m)), "explains live rows are agent-managed");
    await loaded.ext.deactivate?.();
    const history = loaded.store.get("schaltpult.history") as { entries: unknown[] };
    assert.equal(history.entries.length, 1);
  });

  it("Forget: a well-shaped row whose entry is gone from the store is stale, not applied", async () => {
    const loaded = seededLoaded("Forget");
    const forget = loaded.commands.get("schaltpult.forgetSession")!;
    await forget({ ...LOCAL_ROW, sessionId: "gone" });
    assert.deepEqual(loaded.infos, ["That session is no longer in local history for the selected folder."]);
    assert.equal(loaded.warnings.length, 0, "stale rows never reach the confirmation");
    await loaded.ext.deactivate?.();
    const history = loaded.store.get("schaltpult.history") as { entries: unknown[] };
    assert.equal(history.entries.length, 1);
  });

  it("Forget: cancel → cancelled; confirm → applied with the entry removed", async () => {
    const cancelled = seededLoaded("Cancel");
    await cancelled.commands.get("schaltpult.forgetSession")!(LOCAL_ROW);
    assert.deepEqual(cancelled.infos, [], "a cancelled forget shows no message");
    await cancelled.ext.deactivate?.();

    const applied = seededLoaded("Forget");
    await applied.commands.get("schaltpult.forgetSession")!(LOCAL_ROW);
    assert.deepEqual(applied.infos, []);
    await applied.ext.deactivate?.();
    const history = applied.store.get("schaltpult.history") as { entries: unknown[] };
    assert.equal(history.entries.length, 0);
  });

  it("Copy Session ID: no row → invalid; a valid row copies silently, a refused clipboard reports copy-failed", async () => {
    const loaded = loadCompiledExtension();
    const copy = loaded.commands.get("schaltpult.copySessionId")!;
    for (const input of [undefined, null, {}, { sessionId: 5 }, { contextValue: "acpHint", sessionId: "s1" }]) {
      await copy(input);
    }
    assert.ok(loaded.infos.length > 0, "invalid copy explains the row requirement");
    await copy(LOCAL_ROW);
    assert.deepEqual(loaded.errors, [], "a successful copy shows no error");

    const denied = loadCompiledExtension({ copyRejects: true });
    await denied.commands.get("schaltpult.copySessionId")!(LOCAL_ROW);
    assert.deepEqual(denied.errors, ["Couldn't copy the session ID to the clipboard."]);
  });

  it("Load More Sessions: unknown input is invalid with an explanation, never a listing action", async () => {
    const loaded = loadCompiledExtension();
    const more = loaded.commands.get("schaltpult.loadMoreSessions")!;
    for (const input of [undefined, null, "x", {}, { agentName: "demo-agent" }, { agentName: "demo-agent", cwd: 3 }]) {
      await more(input);
    }
    assert.ok(loaded.infos.length > 0, "invalid load-more explains the row requirement");
    assert.ok(
      loaded.infos.every((text) =>
        text === "Load More Sessions needs the 'Load more…' row of an agent in the Agents view."),
    );
  });
});

// --- 06.3-08 (§15.3 step 5): overview view-title commands ---------------------

describe("overview view-title commands (06.3-08)", () => {
  const OVERVIEW_TITLE = [
    "schaltpult.overview.newConversation",
    "schaltpult.overview.findConversation",
    "schaltpult.overview.nextInput",
  ] as const;

  it("contributes the three view-title commands scoped to the overview view", () => {
    const ids = commandIds();
    for (const id of OVERVIEW_TITLE) assert.ok(ids.has(id), `${id} contributed`);
    const entries = pkg.contributes.menus["view/title"].filter((m) => OVERVIEW_TITLE.includes(m.command as never));
    assert.equal(entries.length, 3, "all three appear in view/title");
    for (const entry of entries) {
      assert.ok(entry.when?.includes("view == schaltpult.overview.view"), `${entry.command} scoped to the overview view`);
    }
  });

  it("Next input is disabled at zero attention targets via the schaltpult.overviewNextInput context key", () => {
    const entries = pkg.contributes.menus["view/title"].filter((m) => m.command === "schaltpult.overview.nextInput");
    assert.equal(entries.length, 1);
    assert.match(entries[0].when ?? "", /schaltpult\.overviewNextInput/);
  });
});
