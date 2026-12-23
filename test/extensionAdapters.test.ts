// Phase 3 extension-adapter gap coverage (nyquist audit): the five
// extension.ts behaviors that were previously verified only by grep/build —
// the saveAgentLiteral write-back adapter (R05, AGT-03/T-3-01), the
// onDidChangeConfiguration → panel.onAgentsConfigChanged wiring (03-01-03,
// AGT-06/D-12), the confirmUi non-modal removal adapter (03-02-02,
// AGT-03/T-3-05), the schaltpult.debugAgentsConfig command (03-03-03, AGT-05/T-3-08),
// and the activate() telemetry wiring (03-04-02, OBS-02). All tests drive the
// ACTUAL compiled extension through a controlled `vscode` import stub and
// assert on real side effects (config updates, posts, commands).

import assert from "node:assert/strict";
import {
  AgentConfigurationRepository,
  type AgentConfigurationHost,
} from "../src/host/agentConfigurationRepository.js";
import type { DurableAutoApproveSetting } from "../src/subagents/interactions.js";
import { memoryState, type MemoryState } from "./support/memoryState.js";

// --- fake VS Code surface --------------------------------------------------------

type UpdateCall = {
  resource?: unknown;
  section: string;
  value: unknown;
  target: unknown;
};
type WarningCall = { message: string; items: unknown[] };
type ConfigEvent = { affectsConfiguration(section: string): boolean };

const ConfigurationTarget = {
  Global: 1,
  Workspace: 2,
  WorkspaceFolder: 3,
} as const;

function folderUri(fsPath: string) {
  return { fsPath, toString: () => `file://${fsPath}` };
}

type HarnessOpts = {
  /** inspect("agents") result — decides the write target scope. */
  inspection?: Record<string, unknown>;
  workspaceFolders?: { name: string; uri: ReturnType<typeof folderUri> }[];
  /** Sequential QuickPick answers (finder functions over the item list). */
  pickSteps?: ((
    items: Record<string, unknown>[],
  ) => Record<string, unknown> | undefined)[];
  /** What showWarningMessage resolves with (undefined = dismissal). */
  warningResult?: string;
  /** What showInformationMessage resolves with (08-01 attention adapter). */
  infoResult?: string;
  /** showInformationMessage rejects instead of resolving (08-01). */
  infoRejects?: boolean;
  /** Runs inside showWarningMessage — simulates a concurrent settings edit in the confirm window (WR-02). */
  onWarning?: () => void;
  panelVisible?: boolean;
  /** schaltpult.autoApprovePermissions value visible through the getConfiguration("schaltpult") section. */
  autoApprovePermissions?: string;
  /** schaltpult.busySendMode value visible through the getConfiguration("schaltpult") section. */
  busySendMode?: unknown;
  /** schaltpult.responseReasoningDisplay / responseToolCallDisplay values visible through the "schaltpult" section. */
  responseReasoningDisplay?: unknown;
  responseToolCallDisplay?: unknown;
  /** schaltpult.logLevel value visible through the "schaltpult" section (default: undefined -> info). */
  logLevel?: unknown;
  /** inspect("autoApprovePermissions") result — names the defining VSIX layer. */
  autoApproveInspection?: {
    globalValue?: unknown;
    workspaceValue?: unknown;
    workspaceFolderValue?: unknown;
  };
  /** 09 review WR-02: what showOpenDialog resolves with (default: undefined — cancel). */
  openDialog?: unknown[];
  /** 09 review WR-02: workspace.fs.stat replacement (absent = the guard throws). */
  fsStat?: (uri: { fsPath: string }) => { size: number };
  /** FIX-10: `context.extension` seen by activate() (default: a valid packaged version). */
  extensionContext?: Record<string, unknown>;
};

/** The parts of the panel deps under test; captured from createPanel. */
type CapturedPanelDeps = {
  displayDefaults?(): unknown;
  persistDisplayMode?(kind: string, mode: string): void;
};

type Harness = {
  activate(): void;
  updates: UpdateCall[];
  posts: Record<string, unknown>[];
  warnings: WarningCall[];
  infos: string[];
  errors: string[];
  /** Items passed to each showInformationMessage call (08-01). */
  infoItems: unknown[][];
  picks: Record<string, unknown>[][];
  usage: { name: string; data: unknown }[];
  logErrors: unknown[];
  loggerCalls: { sender: unknown; options: unknown }[];
  openDocs: { content?: string; language?: string }[];
  shownDocs: unknown[];
  /** The activate()-wired autoApproveSetting adapter (CR-01 regression seam). */
  autoApproveSetting: () => DurableAutoApproveSetting;
  /** The activate()-wired busy-send default adapter. */
  sendNowDefault: () => boolean;
  /** How many times the config listener re-pushed the busy-send default. */
  busySendModeChanges(): number;
  /** The `context.globalState` double activate() ran against. */
  globalState: MemoryState;
  /** The `context.workspaceState` Map activate() ran against. */
  workspaceState: Map<string, unknown>;
  /** The deps object activate() handed to createPanel. */
  panelDeps(): CapturedPanelDeps;
  /** Options passed to vscode.window.createTerminal by the auth adapter. */
  createdTerminals: Record<string, unknown>[];
  /** Names of terminals whose show() was called (reveal + focus recording). */
  terminalShows: string[];
  /** Commands routed through vscode.commands.executeCommand. */
  executedCommands: string[];
  /** The compiled extension module exports captured by the last activate(). */
  extension(): Record<string, unknown> | undefined;
  commands: Map<string, (...args: unknown[]) => unknown>;
  fireConfigChange(...sections: string[]): void;
  receive(msg: Record<string, unknown>): Promise<void>;
  lastView(view: string): Record<string, unknown> | undefined;
  flush(): Promise<void>;
};

function createHarness(opts: HarnessOpts = {}): Harness {
  const updates: UpdateCall[] = [];
  const posts: Record<string, unknown>[] = [];
  const warnings: WarningCall[] = [];
  const infos: string[] = [];
  const infoItems: unknown[][] = [];
  const picks: Record<string, unknown>[][] = [];
  const usage: { name: string; data: unknown }[] = [];
  const errors: string[] = [];
  const logErrors: unknown[] = [];
  const loggerCalls: { sender: unknown; options: unknown }[] = [];
  const openDocs: { content?: string; language?: string }[] = [];
  const shownDocs: unknown[] = [];
  const createdTerminals: Record<string, unknown>[] = [];
  const terminalShows: string[] = [];
  const executedCommands: string[] = [];
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  const providers = new Map<string, { resolveWebviewView(v: unknown): void }>();
  const configListeners: ((e: ConfigEvent) => void)[] = [];
  const pickSteps = [...(opts.pickSteps ?? [])];
  let receive: (raw: unknown) => void = () => {};

  const effectiveAgents = () =>
    opts.inspection?.workspaceFolderValue ??
    opts.inspection?.workspaceValue ??
    opts.inspection?.globalValue;

  const makeConfiguration = (resource?: unknown) => ({
    // Mirrors real section semantics: keys are relative to "schaltpult", so only
    // the exact section-relative name resolves (the CR-01 doubled-key guard).
    get: (key: string) =>
      key === "agents" ? effectiveAgents()
        : key === "autoApprovePermissions" ? opts.autoApprovePermissions
        : key === "busySendMode" ? opts.busySendMode
        : key === "responseReasoningDisplay" ? opts.responseReasoningDisplay
        : key === "responseToolCallDisplay" ? opts.responseToolCallDisplay
        : key === "logLevel" ? opts.logLevel
        : undefined,
    inspect: (key: string) =>
      key === "agents" ? { ...opts.inspection }
        : key === "autoApprovePermissions" ? opts.autoApproveInspection
        : undefined,
    update: async (section: string, value: unknown, target: unknown) => {
      updates.push({ resource, section, value, target });
    },
  });

  const outputChannel = () => ({
    appendLine: () => undefined,
    append: () => undefined,
    replace: () => undefined,
    clear: () => undefined,
    show: () => undefined,
    hide: () => undefined,
    dispose: () => undefined,
  });

  const vscodeApi: Record<string, unknown> = {
  EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    ConfigurationTarget,
    Uri: {
      joinPath: (...args: unknown[]) => args[0],
      file: (p: string) => folderUri(p),
    },
    workspace: {
      registerFileSystemProvider: () => ({ dispose: () => undefined }),
      onDidCloseTextDocument: () => ({ dispose: () => undefined }),
      registerTextDocumentContentProvider: () => ({ dispose: () => undefined }),
      isTrusted: true,
      workspaceFolders: opts.workspaceFolders,
      getConfiguration: (_section: string, resource?: unknown) =>
        makeConfiguration(resource),
      onDidChangeConfiguration: (cb: (e: ConfigEvent) => void) => {
        configListeners.push(cb);
        return { dispose: () => undefined };
      },
      onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
      openTextDocument: async (o: { content?: string; language?: string }) => {
        openDocs.push(o);
        return { uri: folderUri(`untitled:doc-${openDocs.length}`) };
      },
      // The guard stays for un-configured use; WR-02 opts in a stat seam.
      fs: {
        stat: async (uri: { fsPath: string }) => {
          if (opts.fsStat === undefined) throw new Error("workspace.fs must not be touched");
          return opts.fsStat(uri);
        },
      },
    },
    env: {
      appName: "test-host-app",
      uriScheme: "vscode-test",
      appHost: "test",
      createTelemetryLogger: (sender: unknown, options: unknown) => {
        loggerCalls.push({ sender, options });
        return {
          logUsage: (name: string, data: unknown) => usage.push({ name, data }),
          logError: (nameOrError: unknown, data: unknown) =>
            logErrors.push({ nameOrError, data }),
        };
      },
    },
    window: {
      createOutputChannel: () => outputChannel(),
      createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }),
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
      registerWebviewViewProvider: (
        id: string,
        provider: { resolveWebviewView(v: unknown): void },
      ) => {
        providers.set(id, provider);
        return { dispose: () => undefined };
      },
      showWarningMessage: async (message: string, ...items: unknown[]) => {
        warnings.push({ message, items });
        opts.onWarning?.();
        return opts.warningResult;
      },
      showInformationMessage: async (text: string, ...items: unknown[]) => {
        infos.push(text);
        infoItems.push(items);
        if (opts.infoRejects) throw new Error("notification surface unavailable");
        return opts.infoResult;
      },
      showErrorMessage: async (text: string) => {
        errors.push(text);
        return undefined;
      },
      showTextDocument: async (doc: unknown) => {
        shownDocs.push(doc);
        return { document: doc };
      },
      showQuickPick: async (items: Record<string, unknown>[]) => {
        picks.push(items);
        const step = pickSteps.shift();
        return step === undefined ? undefined : step(items);
      },
      showWorkspaceFolderPick: async () => undefined,
      showOpenDialog: async () => opts.openDialog,
      createTerminal: (options: Record<string, unknown>) => {
        createdTerminals.push(options);
        return {
          exitStatus: undefined,
          show() {
            terminalShows.push(String(options.name));
          },
          dispose: () => undefined,
        };
      },
      onDidCloseTerminal: () => ({ dispose: () => undefined }),
    },
    commands: {
      registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => {
        commands.set(id, cb);
        return { dispose: () => undefined };
      },
      executeCommand: async (id: string) => {
        executedCommands.push(id);
      },
    },
  };

  const globalState = memoryState();
  const workspaceState = new Map<string, unknown>();
  let capturedPanelDeps: CapturedPanelDeps = {};
  const context = {
    subscriptions: [] as unknown[],
    extensionUri: folderUri("/ext"),
    workspaceState,
    globalState,
    extension: opts.extensionContext ?? { packageJSON: { version: "0.0.0-test" } },
  };
  let autoApproveSetting: () => DurableAutoApproveSetting = () => ({ mode: "ask" });
  let sendNowDefault: () => boolean = () => false;
  let busySendModeChangeCalls = 0;
  let lastExtension: Record<string, unknown> | undefined;

  const webview = {
    options: undefined as unknown,
    html: "",
    asWebviewUri: (u: unknown) => ({ toString: () => String(u) }),
    postMessage: async (m: Record<string, unknown>) => {
      posts.push(m);
      return true;
    },
    onDidReceiveMessage: (cb: (raw: unknown) => void) => {
      receive = cb;
      return { dispose: () => undefined };
    },
  };
  const view = {
    webview,
    visible: opts.panelVisible ?? false,
    onDidDispose: () => ({ dispose: () => undefined }),
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
  };

  const activate = () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require("node:module") as {
      _load: (...args: unknown[]) => unknown;
    };
    const origLoad = Module._load;
    Module._load = function (
      this: unknown,
      request: string,
      ...rest: unknown[]
    ) {
      if (request === "vscode") return vscodeApi;
      if (request === "./vscode/panel.js") {
        const real = origLoad.apply(this, [request, ...rest]) as {
          createPanel(context: unknown, deps: typeof capturedPanelDeps): unknown;
        };
        return {
          ...real,
          createPanel(ctx: unknown, deps: typeof capturedPanelDeps) {
            capturedPanelDeps = deps;
            const handle = real.createPanel(ctx, deps) as { onBusySendModeChanged(): void };
            const original = handle.onBusySendModeChanged.bind(handle);
            handle.onBusySendModeChanged = () => {
              busySendModeChangeCalls++;
              original();
            };
            return handle;
          },
        };
      }
      return origLoad.apply(this, [request, ...rest]);
    } as typeof Module._load;
    let ext: { activate(context: unknown): void };
    try {
      const extPath = require.resolve("../src/extension.js");
      const panelPath = require.resolve("../src/vscode/panel.js");
      delete require.cache[extPath as keyof typeof require.cache];
      delete require.cache[panelPath as keyof typeof require.cache];
      const panelSurfacePath = require.resolve("../src/vscode/panelSurface.js");
      delete require.cache[panelSurfacePath as keyof typeof require.cache];
      const panelCommandsPath = require.resolve("../src/vscode/panelCommands.js");
      delete require.cache[panelCommandsPath as keyof typeof require.cache];
      const loaded = require(extPath) as { activate(context: unknown): void };
    lastExtension = loaded as Record<string, unknown>;
    ext = loaded;
      autoApproveSetting = (ext as unknown as { __autoApproveSettingForTest: () => DurableAutoApproveSetting })
        .__autoApproveSettingForTest;
      sendNowDefault = (ext as unknown as { __sendNowDefaultForTest: () => boolean })
        .__sendNowDefaultForTest;
      ext.activate(context);
    } finally {
      Module._load = origLoad;
    }
    const provider = providers.get("schaltpult.chat.view");
    assert.ok(provider, "activate() must register the schaltpult.chat.view provider");
    provider.resolveWebviewView(view);
  };

  const flush = () =>
    new Promise<void>((r) => {
      setTimeout(r, 0);
    });

  const harness: Harness = {
    activate,
    updates,
    posts,
    warnings,
    infos,
    errors,
    infoItems,
    picks,
    usage,
    logErrors,
    loggerCalls,
    openDocs,
    shownDocs,
    createdTerminals,
    terminalShows,
    executedCommands,
    // Live read: the adapter is wired by activate(), which runs after this
    // literal is built — a bare shorthand would freeze the default.
    autoApproveSetting: () => autoApproveSetting(),
    sendNowDefault: () => sendNowDefault(),
    busySendModeChanges: () => busySendModeChangeCalls,
    globalState,
    workspaceState,
    panelDeps: () => capturedPanelDeps,
    commands,
    extension: () => lastExtension,
    fireConfigChange: (...sections: string[]) => {
      const set = new Set(sections);
      for (const cb of [...configListeners]) {
        cb({ affectsConfiguration: (s: string) => set.has(s) });
      }
    },
    receive: async (msg) => {
      receive(msg);
      await flush();
      await flush();
    },
    lastView(viewName: string) {
      const found = posts.filter((p) => p.t === "view" && p.view === viewName);
      return found[found.length - 1];
    },
    flush,
  };
  return harness;
}

/** Fresh activated harness (helper — every test activates its own instance). */
function activatedHarness(opts: HarnessOpts = {}): Harness {
  const h = createHarness(opts);
  h.activate();
  return h;
}


/** R05 (06.2-31): the literal-array form the typed host route submits. */
const VALID_LITERAL = {
  name: "myagent",
  displayName: "",
  command: "my-agent",
  args: ["--acp"],
};

/** Opens the add form via the registered schaltpult.addAgent command. */
async function openAddForm(h: Harness): Promise<void> {
  await h.commands.get("schaltpult.addAgent")!();
  await h.flush();
}

// --- R06 (06.2-10): scope-aware agent configuration repository -------------------

type RepoScope = Record<string, { command: string }>;

function repoHarness(initial: {
  folder?: RepoScope;
  workspace?: RepoScope;
  user?: RepoScope;
}) {
  const state = {
    folder: initial.folder === undefined ? undefined : { ...initial.folder },
    workspace: initial.workspace === undefined ? undefined : { ...initial.workspace },
    user: initial.user === undefined ? undefined : { ...initial.user },
  };
  const writes: { value: unknown; target: string; resource?: unknown }[] = [];
  const f1 = folderUri("/w/f1"); // the one multi-root folder defining schaltpult.agents
  const host: AgentConfigurationHost = {
    inspectAgents: (resource?: unknown) => {
      if (resource === f1) {
        // Real VS Code resource inspect still carries the outer layers.
        return {
          ...(state.folder === undefined ? {} : { workspaceFolderValue: state.folder }),
          ...(state.workspace === undefined ? {} : { workspaceValue: state.workspace }),
          ...(state.user === undefined ? {} : { globalValue: state.user }),
        };
      }
      return {
        ...(state.folder === undefined ? {} : { workspaceFolderValue: state.folder }),
        ...(state.workspace === undefined ? {} : { workspaceValue: state.workspace }),
        ...(state.user === undefined ? {} : { globalValue: state.user }),
      };
    },
    effectiveAgents: () => state.folder ?? state.workspace ?? state.user,
    folderDefiningAgents: () => (state.folder === undefined ? undefined : { resource: f1 }),
    writeAgents: async (value, target, resource) => {
      writes.push({ value, target, resource });
      if (target === "folder") state.folder = value as RepoScope;
      else if (target === "workspace") state.workspace = value as RepoScope;
      else state.user = value as RepoScope;
    },
  };
  return { repo: new AgentConfigurationRepository(host), state, writes, f1 };
}

describe("agent configuration repository (R06)", () => {
  it("B10: removal targets the key's owning scope even when a higher scope holds an unrelated map", async () => {
    const { repo, state, writes } = repoHarness({
      folder: { other: { command: "f" } },
      user: { userAgent: { command: "u" }, keep: { command: "k" } },
    });

    const plan = repo.planRemoval("userAgent");
    assert.ok(plan.ok, "the shadowed user key is removable from its defining scope");
    const result = await repo.applyRemoval("userAgent");

    assert.deepEqual(result, { status: "applied", target: "user" });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].target, "user");
    assert.deepEqual(writes[0].value, { keep: { command: "k" } });
    assert.deepEqual(state.folder, { other: { command: "f" } }, "folder scope untouched");
  });

  it("B10: removableNames unions every scope's own keys with the effective catalog", () => {
    const { repo } = repoHarness({
      folder: { folderOnly: { command: "f" } },
      workspace: { wsOnly: { command: "w" } },
      user: { userOnly: { command: "u" } },
    });

    const names = repo.removableNames();
    for (const expected of ["folderOnly", "wsOnly", "userOnly"]) {
      assert.ok(names.includes(expected), `${expected} must be removable`);
    }
  });

  it("override chain: folder removal writes the owning folder resource and reports the revealed workspace agent definition", async () => {
    const { repo, state, writes, f1 } = repoHarness({
      folder: { agent: { command: "f" }, fOther: { command: "fo" } },
      workspace: { agent: { command: "w" }, wOther: { command: "wo" } },
    });

    const plan = repo.planRemoval("agent");
    assert.ok(plan.ok);
    if (plan.ok) {
      assert.equal(plan.target, "folder");
      assert.equal((plan as { reveals?: string }).reveals, "workspace");
      assert.equal(plan.folderResource, f1, "the owning folder resource is captured for the write");
    }
    const result = await repo.applyRemoval("agent", plan.ok ? plan.folderResource : undefined);

    assert.deepEqual(result, { status: "applied", target: "folder", reveals: "workspace" });
    assert.equal(writes[0].target, "folder");
    assert.equal(writes[0].resource, f1, "multi-root write lands on the defining folder");
    assert.deepEqual(state.folder, { fOther: { command: "fo" } });
    assert.deepEqual(
      state.workspace,
      { agent: { command: "w" }, wOther: { command: "wo" } },
      "the revealed workspace definition survives untouched",
    );
  });

  it("stale: the key deleted concurrently before apply refuses with no write", async () => {
    const { repo, writes, state } = repoHarness({ user: { agent: { command: "u" } } });
    const plan = repo.planRemoval("agent");
    assert.ok(plan.ok);

    delete state.user!.agent; // concurrent hand edit removes the key first

    const result = await repo.applyRemoval("agent");
    assert.equal(result.status, "stale");
    if (result.status === "stale") {
      assert.match(result.reason, /changed while the removal was pending/);
    }
    assert.deepEqual(writes, [], "no write on the stale apply");
  });

  it("write apply rechecks too: a sibling added after planning survives the write", async () => {
    const { repo, writes, state } = repoHarness({
      user: { keep: { command: "k" } },
    });
    const plan = repo.planWrite("agent", { command: "x" });

    state.user!.handAdded = { command: "hand-added" };
    const result = await repo.applyWrite(plan);

    assert.deepEqual(result, { status: "applied", target: "user" });
    assert.deepEqual(writes[0].value, {
      keep: { command: "k" },
      handAdded: { command: "hand-added" },
      agent: { command: "x" },
    });
  });
});

describe("activate rejects a bad packaged version (FIX-10)", () => {
  it("a missing version aborts activation loudly before any registration", () => {
    const h = createHarness({ extensionContext: {} });
    assert.throws(() => h.activate(), /extension version|packageJSON\.version/);
    assert.equal(h.commands.size, 0, "no command registered when the version is missing");
  });

  it("a numeric version aborts activation loudly before any registration", () => {
    const h = createHarness({ extensionContext: { packageJSON: { version: 7 } } });
    assert.throws(() => h.activate(), /extension version|packageJSON\.version/);
    assert.equal(h.commands.size, 0, "no command registered when the version is invalid");
  });

  it("a valid version activates normally afterwards (the vscode stub is restored)", () => {
    const h = activatedHarness();
    assert.ok(h.commands.size > 0);
  });
});

describe("extension removal adapters through the repository (B10/R07)", () => {
  it("same-key override chain: the actual command adapter removes the workspace override and reports the revealed user definition", async () => {
    const h = activatedHarness({
      inspection: {
        workspaceValue: {
          myagent: { command: "ws-override" },
          wsSibling: { command: "keep-ws" },
        },
        globalValue: {
          myagent: { command: "user-recipe" },
          userSibling: { command: "keep-user" },
        },
      },
      warningResult: "Remove agent",
      panelVisible: false,
    });

    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.equal(h.updates.length, 1, "exactly one settings write");
    assert.equal(h.updates[0].target, ConfigurationTarget.Workspace);
    assert.deepEqual(
      h.updates[0].value,
      { wsSibling: { command: "keep-ws" } },
      "only the workspace override key is deleted; its siblings survive",
    );
    const removed = h.infos.at(-1) ?? "";
    assert.match(removed, /Removed "myagent" from workspace settings\./);
    assert.match(
      removed,
      /The user settings definition is now in effect\./,
      "the revealed lower-scope agentDefinition is reported, not silent",
    );
  });
});

// --- GAP-1: saveAgentLiteral write-back adapter (R05, AGT-03 / T-3-01) ----------

describe("extension saveAgentLiteral adapter", () => {
  it("user-scope write merges into the global object, preserves siblings, targets Global", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { sibling: { command: "keep-me" } } },
    });
    await openAddForm(h);
    await h.receive({ command: "agent-form/submit-argv", values: VALID_LITERAL });

    assert.equal(h.updates.length, 1, "exactly one settings write");
    const upd = h.updates[0];
    assert.equal(upd.section, "agents");
    assert.equal(upd.target, ConfigurationTarget.Global);
    assert.equal(
      upd.resource,
      undefined,
      "user-scope write is not resource-scoped",
    );
    assert.deepEqual(
      upd.value,
      {
        sibling: { command: "keep-me" },
        myagent: { command: "my-agent", args: ["--acp"] },
      },
      "pre-existing siblings survive; the agentDefinition argv is written verbatim",
    );
    assert.match(h.infos.at(-1) ?? "", /user settings/);
  });

  it("workspace-scope write clones the workspace object only and targets Workspace", async () => {
    const h = activatedHarness({
      inspection: {
        workspaceValue: { wsSibling: { command: "keep-ws" } },
        globalValue: { userSibling: { command: "other-scope" } },
      },
    });
    await openAddForm(h);
    await h.receive({ command: "agent-form/submit-argv", values: VALID_LITERAL });

    assert.equal(h.updates.length, 1);
    const upd = h.updates[0];
    assert.equal(upd.target, ConfigurationTarget.Workspace);
    assert.deepEqual(
      upd.value,
      {
        wsSibling: { command: "keep-ws" },
        myagent: { command: "my-agent", args: ["--acp"] },
      },
      "merged from the workspace scope's own object; user-scope keys must not leak in",
    );
  });

  it("folder-scope write resolves the owning folder resource and updates with undefined target", async () => {
    const folder = { name: "a", uri: folderUri("/ws/a") };
    const h = activatedHarness({
      inspection: {
        workspaceFolderValue: { folderSibling: { command: "keep-folder" } },
      },
      workspaceFolders: [folder],
    });
    await openAddForm(h);
    await h.receive({ command: "agent-form/submit-argv", values: VALID_LITERAL });

    assert.equal(h.updates.length, 1);
    const upd = h.updates[0];
    assert.equal(
      upd.resource,
      folder.uri,
      "write goes through the folder-scoped configuration",
    );
    assert.equal(
      upd.target,
      undefined,
      "resource-scoped update passes an undefined target",
    );
    assert.deepEqual(upd.value, {
      folderSibling: { command: "keep-folder" },
      myagent: { command: "my-agent", args: ["--acp"] },
    });
    assert.ok(
      !h.updates.some((u) => u.target === ConfigurationTarget.Workspace),
      "a folder-derived map must never land in workspace scope (WR-04)",
    );
  });

  it("folder target with no resolvable workspace folder fails loudly — no write to any scope (WR-04)", async () => {
    const h = activatedHarness({
      inspection: {
        workspaceFolderValue: { folderSibling: { command: "keep-folder" } },
      },
      workspaceFolders: undefined,
    });
    await openAddForm(h);
    await h.receive({ command: "agent-form/submit-argv", values: VALID_LITERAL });

    assert.deepEqual(
      h.updates,
      [],
      "no scope may receive the folder-derived map",
    );
    const form = h.lastView("add-form") as { errors?: { command?: string } };
    assert.match(
      form?.errors?.command ?? "",
      /folder scope .* no longer present/,
    );
  });

  it("a rename edit folds deleteOldKey into the single write (D-06)", async () => {
    const h = activatedHarness({
      inspection: {
        globalValue: { myagent: { command: "my-agent", args: ["--acp"] } },
      },
    });
    await h.commands.get("schaltpult.editAgent")!({ agentName: "myagent" });
    await h.flush();
    const prefill = (h.lastView("add-form") ?? {}) as {
      prefill?: { name: string; displayName: string; command: string };
      prefillArgs?: string[];
    };
    assert.equal(
      prefill.prefill?.name,
      "myagent",
      "edit flow opens pre-filled",
    );
    assert.deepEqual(
      prefill.prefillArgs,
      ["--acp"],
      "R05: the exact argv rides the edit prefill",
    );

    await h.receive({
      command: "agent-form/submit-argv",
      values: {
        name: "renamed",
        displayName: "",
        command: "my-agent",
        args: ["--acp"],
      },
    });

    assert.equal(h.updates.length, 1);
    const merged = h.updates[0].value as Record<string, unknown>;
    assert.ok(
      !("myagent" in merged),
      "the old key is deleted in the same write",
    );
    assert.ok("renamed" in merged);
    assert.equal(h.updates[0].target, ConfigurationTarget.Global);
  });

  it("R05: quoted and empty-string arguments reach the settings write verbatim through the actual adapter", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { sibling: { command: "keep-me" } } },
    });
    await openAddForm(h);
    await h.receive({
      command: "agent-form/submit-argv",
      values: {
        name: "literal",
        displayName: "",
        command: "my-agent",
        args: ['a "b" c', "", "line\nbreak", "ü"],
      },
    });

    assert.equal(h.updates.length, 1, "exactly one settings write");
    assert.deepEqual(
      (h.updates[0].value as Record<string, { command: string; args?: string[] }>).literal,
      { command: "my-agent", args: ['a "b" c', "", "line\nbreak", "ü"] },
      "the exact ordered argv is written — no tokenization, no filtering",
    );
  });

  it("R05: zero argv writes an agent definition without args", async () => {
    const zero = activatedHarness({
      inspection: { globalValue: { sibling: { command: "keep-me" } } },
    });
    await openAddForm(zero);
    await zero.receive({
      command: "agent-form/submit-argv",
      values: { name: "zero", displayName: "", command: "c", args: [] },
    });
    assert.deepEqual(
      (zero.updates[0].value as Record<string, { command: string; args?: string[] }>).zero,
      { command: "c" },
      "zero rows means no arguments — args omitted, never a guessed argv",
    );

  });
});

// --- GAP-2: onDidChangeConfiguration wiring (03-01-03, AGT-06 / D-12) ------------

describe("extension config-change wiring", () => {
  it("a schaltpult.agents change re-tracks a fresh catalog into the welcome view (WR-01: no overlay outside select-agent)", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { myagent: { command: "my-agent" } } },
    });
    assert.equal(
      h.posts.filter((p) => p.t === "replacement/catalog").length,
      0,
      "positive control: no catalog push before any config change",
    );

    h.fireConfigChange("schaltpult.agents");
    await h.flush();

    assert.equal(
      h.posts.filter((p) => p.t === "replacement/catalog").length,
      0,
      "the replacement/catalog overlay is never pushed outside the select-agent flow",
    );
    const welcome = h.lastView("welcome") as { catalog?: { name: string }[] };
    assert.ok(welcome, "the change re-pushes the welcome view message");
    assert.ok(
      welcome.catalog!.some((e) => e.name === "myagent"),
      "the re-push re-reads the catalog from settings",
    );
  });

  it("a config change affecting something else triggers no catalog push", async () => {
    const h = activatedHarness();
    h.fireConfigChange("schaltpult.logTraffic");
    h.fireConfigChange("someOther.section");
    await h.flush();
    await h.flush();
    assert.equal(
      h.posts.filter((p) => p.t === "replacement/catalog").length,
      0,
    );
  });

  it("11-02 regression: schaltpult.agents invalidation still fires with the new management commands registered — a change mid-removal re-reads the catalog", async () => {
    const h = activatedHarness({
      inspection: {
        globalValue: { myagent: { command: "my-agent" }, sibling: { command: "keep-me" } },
      },
      warningResult: "Remove agent",
      panelVisible: false,
      // A concurrent config change lands inside the removal confirm window.
      onWarning: () => h.fireConfigChange("schaltpult.agents"),
    });
    assert.ok(h.commands.has("schaltpult.editAgent"),
      "the 11-02 commands are registered alongside the AGT-06 listener");

    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.equal(h.updates.length, 1, "the removal write applies");
    const welcome = h.lastView("welcome") as { catalog?: { name: string }[] };
    assert.ok(
      welcome && welcome.catalog!.some((e) => e.name === "sibling"),
      "the listener's re-push reflects current settings — the next render is consistent",
    );
  });
});

// --- GAP-3: confirmUi adapter, hidden panel (03-02-02, AGT-03 / T-3-05) ----------

describe("extension confirmUi adapter", () => {
  it("hidden panel: non-modal warning, dismissal cancels — no settings write, no refusal notice", async () => {
    const h = activatedHarness({
      inspection: {
        globalValue: {
          myagent: { command: "my-agent" },
          sibling: { command: "keep-me" },
        },
      },
      warningResult: undefined, // dismissal
      panelVisible: false,
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.equal(h.warnings.length, 1, "exactly one warning notification");
    const w = h.warnings[0];
    assert.match(
      w.message,
      /myagent/,
      "the message names the agent (D-08 text)",
    );
    assert.deepEqual(
      w.items,
      ["Remove agent"],
      "the confirm label is the only argument",
    );
    assert.ok(
      !w.items.some((i) => typeof i === "object" && i !== null && "modal" in i),
      "no modal option object (D-07: never a global modal dialog)",
    );
    assert.deepEqual(h.updates, [], "dismissal = cancel: no settings write");
    assert.deepEqual(
      h.infos,
      [],
      "no refusal path — the plan was fine, only the confirm was declined",
    );
  });

  it("confirming the warning performs the removal write with siblings preserved", async () => {
    const h = activatedHarness({
      inspection: {
        globalValue: {
          myagent: { command: "my-agent" },
          sibling: { command: "keep-me" },
        },
      },
      warningResult: "Remove agent",
      panelVisible: false,
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.equal(h.updates.length, 1);
    assert.equal(h.updates[0].target, ConfigurationTarget.Global);
    assert.deepEqual(
      h.updates[0].value,
      { sibling: { command: "keep-me" } },
      "exactly the removed key is deleted; siblings survive",
    );
  });

  it("a settings edit made during the confirm window survives the apply-time write (WR-02)", async () => {
    const inspection: { globalValue: Record<string, { command: string }> } = {
      globalValue: {
        myagent: { command: "my-agent" },
        sibling: { command: "keep-me" },
      },
    };
    const h = activatedHarness({
      inspection,
      warningResult: "Remove agent",
      panelVisible: false,
      // Fires between the plan (before the warning) and apply() (after
      // confirm): a hand settings.json edit adds a sibling entry.
      onWarning: () => {
        inspection.globalValue.handAdded = { command: "hand-added" };
      },
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.equal(h.updates.length, 1);
    assert.deepEqual(
      h.updates[0].value,
      { sibling: { command: "keep-me" }, handAdded: { command: "hand-added" } },
      "the apply-time write re-plans from the current scope object instead of the stale plan snapshot",
    );
  });

  it("apply() refuses when the agent vanished during the confirm window (WR-02)", async () => {
    const inspection: { globalValue: Record<string, { command: string }> } = {
      globalValue: { myagent: { command: "my-agent" } },
    };
    const h = activatedHarness({
      inspection,
      warningResult: "Remove agent",
      panelVisible: false,
      onWarning: () => {
        delete inspection.globalValue.myagent;
      },
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.deepEqual(h.updates, [], "no settings write when the plan no longer holds");
    assert.match(
      h.errors.at(-1) ?? "",
      /schaltpult\.agents changed while the removal was pending/,
      "the refusal surfaces the re-run guidance as an error notification",
    );
  });
});

// --- GAP-4: schaltpult.debugAgentsConfig command (03-03-03, AGT-05 / T-3-08) ------------

describe("extension debugAgentsConfig command", () => {
  it("opens a JSON untitled document with the allow-listed report — no filesystem write", async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require("node:fs") as Record<string, unknown> & {
      promises: Record<string, unknown>;
    };
    let fsWrites = 0;
    const counting = () => {
      fsWrites += 1;
      throw new Error("fs write must not happen");
    };
    const touched: [Record<string, unknown>, string, unknown][] = [
      [fs, "writeFileSync", fs.writeFileSync],
      [fs, "writeFile", fs.writeFile],
      [fs.promises, "writeFile", fs.promises.writeFile],
    ];
    for (const [obj, key, orig] of touched) obj[key] = counting;

    const h = activatedHarness({
      inspection: {
        globalValue: { myagent: { command: "my-agent", args: ["--acp"] } },
      },
    });
    try {
      await h.commands.get("schaltpult.debugAgentsConfig")!();
    } finally {
      for (const [obj, key, orig] of touched) obj[key] = orig;
    }

    assert.equal(fsWrites, 0, "no fs write API is touched");
    assert.equal(h.openDocs.length, 1, "exactly one untitled document");
    assert.equal(h.openDocs[0].language, "json");
    const report = JSON.parse(h.openDocs[0].content!);
    assert.deepEqual(
      Object.keys(report).sort(),
      [
        "agentInfo",
        "agents",
        "arch",
        "configLayers",
        "platform",
        "searchPath",
        "workspaceFolders",
      ],
      "top-level keys are exactly the allow-listed set (D-13)",
    );
    assert.ok(
      report.agents.some((a: { name: string }) => a.name === "myagent"),
      "the settings agent is projected into the report",
    );
    assert.equal(h.shownDocs.length, 1, "the opened document is revealed");
    assert.equal(
      (h.shownDocs[0] as { uri: { fsPath: string } }).uri.fsPath,
      "untitled:doc-1",
      "showTextDocument received exactly the document openTextDocument returned",
    );
  });
});

// --- GAP-5: activate() telemetry wiring (03-04-02, OBS-02) -----------------------

describe("extension telemetry wiring", () => {
  it("activate() logs exactly one activation event and nothing else, via createTelemetryLogger", () => {
    const h = activatedHarness();
    assert.equal(
      h.loggerCalls.length,
      1,
      "exactly one createTelemetryLogger construction",
    );
    const sender = h.loggerCalls[0].sender as Record<string, unknown>;
    assert.equal(typeof sender.sendEventData, "function");
    assert.equal(typeof sender.sendErrorData, "function");
    const options = h.loggerCalls[0].options as {
      additionalCommonProperties?: Record<string, string>;
    };
    assert.deepEqual(
      Object.keys(options.additionalCommonProperties ?? {}).sort(),
      ["appHost", "appName", "uriScheme"],
    );
    assert.deepEqual(
      h.usage,
      [{ name: "activation", data: undefined }],
      "exactly one activation usage event, no payload",
    );
    assert.deepEqual(
      h.logErrors,
      [],
      "zero error events from activation alone",
    );
  });

  it("schaltpult.debugAgentsConfig is silent on telemetry (support artifact, not user activity)", async () => {
    const h = activatedHarness();
    await h.commands.get("schaltpult.debugAgentsConfig")!();
    assert.deepEqual(
      h.usage.map((u) => u.name),
      ["activation"],
    );
  });
});

// --- CR-01: the global auto-approve setting must flow through the real
// getConfiguration("schaltpult") section semantics — the key is section-relative,
// so "schaltpult.autoApprovePermissions" would look up schaltpult.schaltpult.* and never match.

describe("extension autoApproveSetting adapter", () => {
  it("reads schaltpult.autoApprovePermissions via the section-relative key — a global allowAll activates", () => {
    const h = activatedHarness({
      autoApprovePermissions: "allowAll",
      autoApproveInspection: { globalValue: "allowAll" },
    });
    assert.deepEqual(h.autoApproveSetting(), { mode: "allowAll", layer: "global" });
  });

  it("a workspace or folder allowAll names the project layer (SET-03)", () => {
    const workspace = activatedHarness({
      autoApprovePermissions: "allowAll",
      autoApproveInspection: { workspaceValue: "allowAll" },
    });
    assert.deepEqual(workspace.autoApproveSetting(), { mode: "allowAll", layer: "project" });
    const folder = activatedHarness({
      autoApprovePermissions: "allowAll",
      autoApproveInspection: { globalValue: "ask", workspaceFolderValue: "allowAll" },
    });
    assert.deepEqual(folder.autoApproveSetting(), { mode: "allowAll", layer: "project" });
  });

  it("unset or any other value defaults to ask", () => {
    const h = activatedHarness();
    assert.deepEqual(h.autoApproveSetting(), { mode: "ask" });
    const h2 = activatedHarness({ autoApprovePermissions: "once" });
    assert.deepEqual(h2.autoApproveSetting(), { mode: "ask" });
  });
});

describe("extension busySendMode adapter", () => {
  it("reads schaltpult.busySendMode via the section-relative key and falls back to queue", () => {
    assert.equal(activatedHarness().sendNowDefault(), false);
    assert.equal(activatedHarness({ busySendMode: "queue" }).sendNowDefault(), false);
    assert.equal(activatedHarness({ busySendMode: "sendNow" }).sendNowDefault(), true);
    assert.equal(activatedHarness({ busySendMode: "later" }).sendNowDefault(), false);
  });

  it("an onDidChangeConfiguration for schaltpult.busySendMode re-pushes the composer default", () => {
    const h = activatedHarness();
    h.fireConfigChange("schaltpult.busySendMode");
    assert.equal(h.busySendModeChanges(), 1);
    h.fireConfigChange("schaltpult.logTraffic");
    assert.equal(h.busySendModeChanges(), 1, "unrelated keys do not re-push");
  });
});

// --- U01/B12: auth terminal reveal adapter and return navigation ----------

describe("extension adapter: auth terminal reveal and return (U01/B12)", () => {
  it("the auth terminal adapter maps the literal launch and reveals the terminal exactly once", () => {
    const h = activatedHarness();
    const adapterFactory = h.extension()?.__authTerminalAdapterForTest as
      | (() => (launch: Record<string, unknown>) => { dispose(): void })
      | undefined;
    assert.ok(adapterFactory, "extension must expose the auth terminal adapter seam");
    const adapter = adapterFactory();
    const terminal = adapter({
      name: "Demo Agent (sign in)",
      cwd: "/ws",
      command: "demo-agent",
      args: ["serve", "--login"],
      env: { ACP_INTERACTIVE_LOGIN: "1" },
    });
    assert.equal(h.createdTerminals.length, 1, "one native terminal created");
    assert.deepEqual(h.createdTerminals[0], {
      name: "Demo Agent (sign in)",
      cwd: "/ws",
      shellPath: "demo-agent",
      shellArgs: ["serve", "--login"],
      env: { ACP_INTERACTIVE_LOGIN: "1" },
    }, "literal argv and env passed through without shell joining");
    assert.deepEqual(h.terminalShows, ["Demo Agent (sign in)"], "hidden-terminal sign-in calls show() (reveal + focus)");
    terminal.dispose();
  });

  it("Return to chat uses the existing schaltpult.openChatPanel reveal command path", async () => {
    const h = activatedHarness();
    const open = h.commands.get("schaltpult.openChatPanel")!;
    assert.ok(open, "existing panel-reveal command registered");
    await open();
    assert.ok(h.executedCommands.includes("schaltpult.chat.view.focus"), "reveal routes through the view focus command");
  });
});

describe("extension attention notification adapter (08-01)", () => {
  it("routes message + spread actions through the public non-modal API and returns its result verbatim", async () => {
    const h = activatedHarness({ infoResult: "Open conversation" });
    const adapter = (h.extension()?.__attentionAdapterForTest as () => unknown)() as
      | ((message: string, actions: readonly string[]) => Promise<string | undefined>)
      | undefined;
    assert.ok(adapter, "activate() wires the public notification adapter");
    const result = await adapter("Conversation 1: 2 requests need your answer", ["Open conversation"]);
    assert.equal(result, "Open conversation", "the chosen item resolves verbatim");
    assert.deepEqual(h.infoItems.at(-1), ["Open conversation"], "actions spread as items, no options object");
    assert.equal(h.infos.at(-1), "Conversation 1: 2 requests need your answer");
    assert.ok(
      !h.infoItems.at(-1)!.some((i) => typeof i === "object" && i !== null && "modal" in i),
      "never modal",
    );
  });

  it("dismissal resolves undefined; API rejections propagate as failures, never as dismissal", async () => {
    const dismissed = activatedHarness({});
    const adapterOk = (dismissed.extension()?.__attentionAdapterForTest as () => unknown)() as (
      message: string,
      actions: readonly string[],
    ) => Promise<string | undefined>;
    assert.equal(await adapterOk("m", ["Open conversation"]), undefined, "native dismissal is undefined");

    const failing = activatedHarness({ infoRejects: true });
    const adapterBad = (failing.extension()?.__attentionAdapterForTest as () => unknown)() as (
      message: string,
      actions: readonly string[],
    ) => Promise<string | undefined>;
    await assert.rejects(() => adapterBad("m", ["Open conversation"]), /notification surface unavailable/);
  });
});

// --- 09 review WR-02: the native attachment-dialog adapter supplies size ---

describe("pickAttachmentFiles adapter (09 review WR-02)", () => {
  const pickerOf = (h: Harness) =>
    h.extension()!.pickAttachmentFiles as () => Promise<{ fsPath: string; size?: number }[] | undefined>;

  it("stats each picked uri so the pre-read cap and chip size labels get real sizes", async () => {
    const h = activatedHarness({
      openDialog: [folderUri("/w/a.txt"), folderUri("/w/b.bin")],
      fsStat: (uri) => ({ size: uri.fsPath.endsWith("b.bin") ? 4096 : 12 }),
    });
    assert.deepEqual(await pickerOf(h)(), [
      { fsPath: "/w/a.txt", size: 12 },
      { fsPath: "/w/b.bin", size: 4096 },
    ]);
  });

  it("a stat failure degrades to a sizeless pick, never blocking the dialog result", async () => {
    const h = activatedHarness({
      openDialog: [folderUri("/w/x.txt")],
      fsStat: () => {
        throw new Error("stat unavailable");
      },
    });
    assert.deepEqual(await pickerOf(h)(), [{ fsPath: "/w/x.txt" }]);
  });

  it("dialog cancellation resolves undefined", async () => {
    const h = activatedHarness({});
    assert.equal(await pickerOf(h)(), undefined);
  });
});

// --- 11-02: agent management command handlers (tree placements, B13 guards) ------

describe("agent management command handlers (11-02)", () => {
  it("schaltpult.editAgent({agentName}) reveals the panel and opens the pre-filled edit form", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { myagent: { command: "my-agent", args: ["--acp"] } } },
    });
    await h.commands.get("schaltpult.editAgent")!({ agentName: "myagent" });
    await h.flush();
    assert.ok(
      h.executedCommands.includes("schaltpult.chat.view.focus"),
      "the panel is revealed first",
    );
    const form = h.lastView("add-form") as { prefill?: { name: string } };
    assert.equal(form?.prefill?.name, "myagent", "reaches panel.editAgent('myagent')");
  });

  it("schaltpult.editAgent: undefined and malformed args are a no-op (B13/T-11-02)", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { myagent: { command: "my-agent" } } },
    });
    for (const input of [undefined, {}, { agentName: 42 }, "myagent", null]) {
      await h.commands.get("schaltpult.editAgent")!(input);
      await h.flush();
    }
    assert.equal(
      h.executedCommands.filter((c) => c === "schaltpult.chat.view.focus").length,
      0,
      "no reveal for any unknown input",
    );
    assert.equal(h.picks.length, 0, "no pick for any unknown input");
    assert.equal(h.lastView("add-form"), undefined, "the edit form never opens");
    assert.deepEqual(h.updates, [], "no settings write");
  });

  it("schaltpult.removeAgent({agentName}) skips the QuickPick and drives requestRemoveAgent directly", async () => {
    const h = activatedHarness({
      inspection: {
        globalValue: {
          myagent: { command: "my-agent" },
          sibling: { command: "keep-me" },
        },
      },
      warningResult: "Remove agent",
      panelVisible: false,
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.equal(h.picks.length, 0, "the selection QuickPick never runs (D-remove-arg)");
    assert.ok(h.executedCommands.includes("schaltpult.chat.view.focus"), "the panel is revealed");
    assert.equal(h.updates.length, 1, "the removal write happens");
    assert.deepEqual(h.updates[0].value, { sibling: { command: "keep-me" } });
  });

  it("schaltpult.removeAgent with no arg guides to the row context menu — no picker, no write", async () => {
    const h = activatedHarness({
      inspection: {
        globalValue: {
          myagent: { command: "my-agent" },
          sibling: { command: "keep-me" },
        },
      },
      warningResult: "Remove agent",
      panelVisible: false,
    });
    await h.commands.get("schaltpult.removeAgent")!();
    await h.flush();
    await h.flush();

    assert.equal(h.picks.length, 0, "the palette QuickPick is gone (de-picker)");
    assert.match(h.infos.at(-1) ?? "", /Agents view/, "the guidance message is shown");
    assert.deepEqual(h.updates, [], "no write without an agent row");
  });

  it("schaltpult.removeAgent with a malformed agentName never removes — guidance only", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { myagent: { command: "my-agent" } } },
      warningResult: undefined,
      panelVisible: false,
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: 42 });
    await h.flush();
    await h.flush();
    assert.equal(h.picks.length, 0, "malformed arg never reaches a picker or a removal");
    assert.match(h.infos.at(-1) ?? "", /Agents view/);
    assert.deepEqual(h.updates, [], "no write from a dismissed pick");
  });

});

// --- display-mode composition ----------------------------------------------------

describe("display-mode composition (extension.ts wiring)", () => {

  it("persistDisplayMode writes the choice to globalState, never workspaceState", () => {
    const h = activatedHarness();
    const deps = h.panelDeps();
    assert.ok(deps.persistDisplayMode, "panel deps must expose persistDisplayMode");
    deps.persistDisplayMode("tool", "show");
    assert.deepEqual(h.globalState.get("schaltpult.displayModes"), { toolMode: "show" });
    assert.equal(h.workspaceState.has("schaltpult.displayModes"), false);
  });

  it("displayDefaults maps the two settings field-for-field, a malformed field falls back to auto", () => {
    const h = activatedHarness({
      responseReasoningDisplay: "collapsed",
      responseToolCallDisplay: "hide",
    });
    const deps = h.panelDeps();
    assert.ok(deps.displayDefaults, "panel deps must expose displayDefaults");
    assert.deepEqual(deps.displayDefaults(), { reasoningMode: "collapsed", toolMode: "hide" });
    assert.deepEqual(
      activatedHarness({ responseReasoningDisplay: "Show", responseToolCallDisplay: "hide" }).panelDeps().displayDefaults!(),
      { reasoningMode: "auto", toolMode: "hide" },
    );
  });

  it("a persisted slot beats the setting for its own field only", () => {
    const h = createHarness({ responseReasoningDisplay: "collapsed" });
    h.globalState.update("schaltpult.displayModes", { toolMode: "show" });
    h.activate();
    assert.deepEqual(h.panelDeps().displayDefaults!(), { reasoningMode: "collapsed", toolMode: "show" });
  });
});
