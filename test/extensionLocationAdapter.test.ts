import assert from "node:assert/strict";
import { resolveAgentPath as resolveLocationPath } from "../src/util/pathFamily.js";
const ACP_LOCATION_SCHEME = "acp-location";
type LocationUri = { scheme: string; path: string; query: string };

function activateHarness() {
  const subscriptions: { dispose(): void }[] = [];
  const providers = new Map<string, { provideTextDocumentContent(uri: LocationUri): string | undefined }>();
  const unregistered: string[] = [];
  const opened: LocationUri[] = [];
  const shown: LocationUri[] = [];
  const shownOptions: unknown[] = [];
  let text = "unsaved\nsecond\nthird";
  let selection: unknown;
  let revealed: unknown;
  let openLocation!: (path: string, line?: number) => Promise<void>;
  const disposable = () => ({ dispose() {} });
  const sourceUri = { scheme: "file", path: "/host/source.ts", query: "" };
  const vscode = {
    EventEmitter: class { event = disposable; fire() {} dispose() {} },
    Uri: { file: (path: string) => ({ ...sourceUri, path }), from: (uri: LocationUri) => uri },
    Position: class { constructor(readonly line: number, readonly character: number) {} },
    Selection: class { constructor(readonly anchor: unknown, readonly active: unknown) {} },
    Range: class { constructor(readonly start: unknown, readonly end: unknown) {} },
    workspace: {
      isTrusted: true,
      getConfiguration: () => ({ get: () => undefined }),
      onDidChangeConfiguration: disposable,
      onDidChangeWorkspaceFolders: disposable,
      registerFileSystemProvider: () => ({ dispose: () => undefined }),
      onDidCloseTextDocument: () => ({ dispose: () => undefined }),
      registerTextDocumentContentProvider: (scheme: string, provider: { provideTextDocumentContent(uri: LocationUri): string | undefined }) => {
        providers.set(scheme, provider);
        return { dispose() { providers.delete(scheme); unregistered.push(scheme); } };
      },
      openTextDocument: async (uri: LocationUri) => {
        opened.push(uri);
        const content = uri.scheme === "file" ? text : providers.get(uri.scheme)?.provideTextDocumentContent(uri);
        assert.notEqual(content, undefined, "only a registered capture can open");
        return { uri, languageId: "typescript", lineCount: content!.split("\n").length, getText: () => content };
      },
      fs: new Proxy({}, { get() { throw new Error("filesystem write/read APIs must not be used by this document adapter"); } }),
    },
    CodeActionKind: { QuickFix: "quickfix" },
    languages: { registerCodeActionsProvider: () => ({ dispose() {} }), setTextDocumentLanguage: async (doc: { languageId: string }, languageId: string) => { assert.equal(languageId, "typescript"); return doc; } },
    env: { createTelemetryLogger: () => ({ logUsage() {}, logError() {} }) },
    window: {
      createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
      registerWebviewViewProvider: disposable,
      createTreeView: () => ({ ...disposable(), onDidCollapseElement: disposable, onDidExpandElement: disposable }),
      onDidCloseTerminal: disposable,
      showTextDocument: async (doc: { uri: LocationUri }, options?: unknown) => {
        shown.push(doc.uri);
        shownOptions.push(options);
        return {
          set selection(value: unknown) { selection = value; },
          revealRange(value: unknown) { revealed = value; },
        };
      },
    },
    commands: { registerCommand: disposable, executeCommand: async () => undefined },
  };
  const Module = require("node:module") as { _load: (...args: unknown[]) => unknown };
  const original = Module._load;
  Module._load = function(this: unknown, request: string, ...args: unknown[]) {
    if (request === "vscode") return vscode;
    if (request === "./vscode/panel.js") return {
      PANEL_VIEW_ID: "schaltpult.chat.view",
      createPanel: (_context: unknown, deps: { openLocation: typeof openLocation }) => {
        openLocation = deps.openLocation;
        return {
          overviewPort: {
                    subscribe: () => () => undefined,
                    snapshot: () => ({ overviewRev: 0, selection: { t: "none" }, cards: [], counts: { open: 0 } }),
                    openChatIds: () => [],
                    restartOfferedChatIds: () => [],
                    childIdsByChat: () => ({}),
                    childIntents: {
                      select: () => undefined,
                      toggleExpand: () => undefined,
                      toggleIdleGroup: () => undefined,
                      cancel: () => undefined,
                    },
                    actions: {
                      start: () => undefined,
                      find: () => undefined,
                      nextInput: () => undefined,
                      rename: () => undefined,
                      cancelTurn: () => undefined,
                      restartRequest: () => undefined,
                      closeRequest: () => undefined,
                      closeConfirm: () => undefined,
                      closeCancel: () => undefined,
                    },
                  },
          overview: {
            subscribe: () => () => undefined,
            snapshot: () => ({ overviewRev: 0, selection: { t: "none" }, cards: [], counts: { open: 0 } }),
            openChatIds: () => [],
          },
          onAuthFlowChange() {},
          flushMessageDismissals: async () => undefined,
        };
      },
    };
    return original.apply(this, [request, ...args]);
  } as typeof Module._load;
  let extension!: { activate(context: unknown): void; deactivate(): Promise<void> };
  try {
    const extensionPath = require.resolve("../src/extension.js");
    delete require.cache[extensionPath];
    extension = require(extensionPath);
    extension.activate({
      subscriptions,
      extension: { packageJSON: { version: "0.0.0-test" } },
      workspaceState: { get: () => undefined, update: async () => undefined },
    });
  } finally { Module._load = original; }
  return {
    openLocation: (path: string, line?: number) => openLocation(path, line),
    opened, shown, shownOptions, providers, unregistered,
    setText(value: string) { text = value; },
    selection: () => selection,
    revealed: () => revealed,
    async dispose() { for (const subscription of subscriptions) subscription.dispose(); await extension.deactivate(); },
  };
}

describe("extension read-only location adapter", () => {
  it("B14: a parent-relative UNC location resolves host-side to the sibling file before the adapter opens it read-only", async () => {
    // Key link: stored location index → host cwd + path-family resolver → opener.
    const resolved = resolveLocationPath("..\\other.txt", "\\\\server\\share\\sub");
    assert.equal(resolved, "\\\\server\\share\\other.txt");
    const h = activateHarness();
    try {
      await h.openLocation(resolved!, 2);
      assert.equal(h.opened[0].scheme, "file");
      assert.equal(h.opened[1].scheme, ACP_LOCATION_SCHEME);
      const provider = h.providers.get(ACP_LOCATION_SCHEME)!;
      assert.equal(provider.provideTextDocumentContent(h.shown[0]), "unsaved\nsecond\nthird");
    } finally { await h.dispose(); }
  });

  it("captures the current document buffer but only reveals the read-only custom document; clamps line and disposes provider", async () => {
    const h = activateHarness();
    try {
      await h.openLocation("/host/source.ts", 999);
      assert.equal(h.opened[0].scheme, "file", "source read obtains unsaved buffer");
      assert.equal(h.opened[1].scheme, ACP_LOCATION_SCHEME);
      assert.deepEqual(h.shown, [h.opened[1]], "writable source document is never shown");
      const provider = h.providers.get(ACP_LOCATION_SCHEME)!;
      assert.equal(provider.provideTextDocumentContent(h.shown[0]), "unsaved\nsecond\nthird");
      h.setText("changed after capture");
      assert.equal(provider.provideTextDocumentContent(h.shown[0]), "unsaved\nsecond\nthird");
      assert.deepEqual(JSON.parse(JSON.stringify(h.selection())), { anchor: { line: 2, character: 0 }, active: { line: 2, character: 0 } });
      assert.deepEqual(JSON.parse(JSON.stringify(h.revealed())), { start: { line: 2, character: 0 }, end: { line: 2, character: 0 } });
      assert.equal(provider.provideTextDocumentContent({ ...h.shown[0], query: "forged" }), undefined);
    } finally { await h.dispose(); }
    assert.ok(h.unregistered.includes(ACP_LOCATION_SCHEME));
    assert.equal(h.providers.has(ACP_LOCATION_SCHEME), false);
  });
  it("opens location tabs as non-preview so a second open keeps the first tab", async () => {
    const h = activateHarness();
    try {
      await h.openLocation("/host/source.ts");
      await h.openLocation("/host/source.ts");
      assert.equal(h.shown.length, 2);
      assert.deepEqual(h.shownOptions, [{ preview: false }, { preview: false }]);
    } finally { await h.dispose(); }
  });
  it("preserves first-line selection and does not select when line is omitted", async () => {
    const h = activateHarness();
    try {
      await h.openLocation("/host/source.ts");
      assert.equal(h.selection(), undefined);
      assert.equal(h.revealed(), undefined);
      await h.openLocation("/host/source.ts", 1);
      assert.deepEqual(JSON.parse(JSON.stringify(h.selection())), { anchor: { line: 0, character: 0 }, active: { line: 0, character: 0 } });
    } finally { await h.dispose(); }
  });

  it("B14 matrix: mixed-separator UNC sibling and drive-root locations open read-only with line args", async () => {
    const h = activateHarness();
    try {
      const unc = resolveLocationPath("..//other.txt", "\\\\server\\share\\sub\\");
      assert.equal(unc, "\\\\server\\share\\other.txt");
      await h.openLocation(unc!, 1);
      assert.equal(h.opened[1].scheme, ACP_LOCATION_SCHEME);
      assert.deepEqual(JSON.parse(JSON.stringify(h.selection())), { anchor: { line: 0, character: 0 }, active: { line: 0, character: 0 } });

      const drive = resolveLocationPath("..\\..\\x.ts", "C:\\ws");
      assert.equal(drive, "C:\\x.ts");
      await h.openLocation(drive!);
      assert.equal(h.shown.filter((u) => u.scheme === ACP_LOCATION_SCHEME).length, 2);
    } finally { await h.dispose(); }
  });

  it("B14 matrix: stale locations never open — disposed service rejects and late captures stay unreadable", async () => {
    const h = activateHarness();
    let shown!: LocationUri;
    try {
      await h.openLocation("\\\\server\\share\\other.txt", 2);
      shown = h.shown[0];
    } finally { await h.dispose(); }
    assert.equal(h.unregistered.includes(ACP_LOCATION_SCHEME), true);
    assert.equal(h.providers.has(ACP_LOCATION_SCHEME), false, "no provider answers after disposal");
    await assert.rejects(h.openLocation("\\\\server\\share\\other.txt"), /disposed|cannot|unknown/i);
    void shown;
  });
});
