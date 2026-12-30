import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bustRequireCache,
  createSettingsConfiguration,
  createVscodeApi,
  createVscodeStub,
  hostVscodeStub,
  loadCompiledExtension,
  loadWithVscodeStub,
  resetExtensionModules,
} from "./support/vscodeStub.js";

describe("shared vscode stub loader (SUP-F9)", () => {
  it("merges one-level overlay sections over the shared base", async () => {
    const api = createVscodeApi({
      Uri: { parse: () => ({ toString: () => "custom" }) },
      commands: { executeCommand: async () => "done" },
    }) as {
      Uri: { file(path: string): { fm: string }; parse(input: string): { toString(): string }; joinPath(...parts: string[]): { toString(): string } };
      workspace: { fs: { stat(): Promise<unknown> }; getConfiguration(): unknown };
      commands: { executeCommand(): Promise<unknown> };
    };
    assert.equal(api.Uri.parse("x").toString(), "custom");
    assert.equal(typeof api.Uri.joinPath("a", "b").toString, "function");
    assert.equal(typeof api.Uri.file("a").fm, "undefined");
    assert.equal(typeof api.workspace.fs.stat, "function");
    assert.equal(typeof api.workspace.getConfiguration, "function");
    assert.equal(await api.commands.executeCommand(), "done");
  });

  it("installs the vscode stub for fn, restores the require cache, and busts requested modules", () => {
    // Inside dist-test, so the module can resolve the generated `vscode` stub package.
    const dir = mkdtempSync(join(__dirname, "..", "vscode-stub-"));
    const modulePath = join(dir, "reads-vscode.js");
    writeFileSync(modulePath, "module.exports = require('vscode');\n");
    const api1 = createVscodeApi({ env: { marker: "one" } });
    const api2 = createVscodeApi({ env: { marker: "two" } });
    try {
      const first = loadWithVscodeStub({ api: api1, bust: [modulePath] }, () => require(modulePath) as { env: { marker: string } });
      assert.equal(first.env.marker, "one");
      // Same stub again returns the cached module unless the path is busted.
      const cached = loadWithVscodeStub({ api: api2 }, () => require(modulePath) as { env: { marker: string } });
      assert.equal(cached.env.marker, "one");
      bustRequireCache([modulePath]);
      const fresh = loadWithVscodeStub({ api: api2, bust: [modulePath] }, () => require(modulePath) as { env: { marker: string } });
      assert.equal(fresh.env.marker, "two");
      assert.throws(() => loadWithVscodeStub({ api: api1 }, () => { throw new Error("boom"); }), /boom/);
      // The cache is restored after the throw.
      assert.equal(require(modulePath), fresh);
      assert.throws(() => require("vscode"), /vscode is only available inside loadWithVscodeStub/);
    } finally {
      delete require.cache[modulePath];
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hostVscodeStub backs workspace.getConfiguration with a mutable settings record", () => {
    const settings: Record<string, unknown> = { logTraffic: true };
    const api = hostVscodeStub({ env: { appName: "probe" } }, settings) as {
      workspace: { getConfiguration(): { get(key: string, fallback?: unknown): unknown; inspect(key: string): unknown; update(key: string, value: unknown): Promise<void> } };
      env: { appName: string };
    };
    settings.logTraffic = false;
    assert.equal(api.workspace.getConfiguration().get("logTraffic"), false);
    assert.equal(api.workspace.getConfiguration().get("missing", "default"), "default");
    assert.equal(api.workspace.getConfiguration().inspect("missing"), undefined);
    assert.equal(api.env.appName, "probe");
  });

  it("createSettingsConfiguration update writes through the backing record", async () => {
    const settings: Record<string, unknown> = {};
    const configuration = createSettingsConfiguration(settings);
    await configuration.update("agents", { demo: { command: "demo" } });
    assert.deepEqual(configuration.get("agents"), { demo: { command: "demo" } });
    assert.deepEqual(settings.agents, { demo: { command: "demo" } });
  });

  it("createVscodeStub records commands, messages and the workspace state", async () => {
    const stub = createVscodeStub({ warningAnswer: "Cancel", openDialogResult: [{ fsPath: "/chosen" }], copyRejects: true });
    const api = stub.api as {
      commands: { registerCommand(id: string, cb: (...args: unknown[]) => unknown): { dispose(): void }; executeCommand(command: string, ...args: unknown[]): Promise<void> };
      window: { showWarningMessage(message: string, ...buttons: string[]): Promise<unknown>; showInformationMessage(text: string): Promise<unknown>; showErrorMessage(text: string): Promise<unknown>; showOpenDialog(): Promise<unknown> };
      env: { clipboard: { writeText(text: string): Promise<void> } };
    };
    api.commands.registerCommand("demo.run", () => "ran");
    assert.equal(stub.commands.get("demo.run")!(), "ran");
    await api.commands.executeCommand("other.cmd", 1);
    assert.deepEqual(stub.executedCommands, [{ command: "other.cmd", args: [1] }]);
    assert.equal(await api.window.showWarningMessage("Remove?", "Cancel", "Remove"), "Cancel");
    assert.deepEqual(stub.warnings, [{ message: "Remove?", buttons: ["Cancel", "Remove"] }]);
    await api.window.showInformationMessage("Info");
    await api.window.showErrorMessage("Bad");
    assert.deepEqual(stub.infos, ["Info"]);
    assert.deepEqual(stub.errors, ["Bad"]);
    assert.deepEqual(await api.window.showOpenDialog(), [{ fsPath: "/chosen" }]);
    await stub.context.workspaceState.update("key", 7);
    assert.equal(stub.context.workspaceState.get("key"), 7);
    assert.equal(stub.store.get("key"), 7);
    await assert.rejects(api.env.clipboard.writeText("x"), /clipboard denied/);
  });

  it("loadCompiledExtension binds vscode during require and activate and restores the require cache", () => {
    const dir = mkdtempSync(join(__dirname, "..", "compiled-ext-"));
    const entry = join(dir, "entry.js");
    writeFileSync(entry, "module.exports = { activate(ctx) { ctx.name = require('vscode').env.appName; } };\n");
    const context: { name?: string } = {};
    try {
      const ext = loadCompiledExtension<{ activate(ctx: { name?: string }): void }>({
        api: hostVscodeStub({ env: { appName: "probe-app" } }),
        context,
        entry,
      });
      assert.equal(typeof ext.activate, "function");
      assert.equal(context.name, "probe-app");
      // The cache is restored after the call.
      assert.throws(() => require("vscode"), /vscode is only available inside loadWithVscodeStub/);
    } finally {
      delete require.cache[entry];
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resetExtensionModules busts extension and src/vscode entries", () => {
    const dir = mkdtempSync(join(tmpdir(), "reset-modules-"));
    const vscodeDir = join(dir, "src", "vscode");
    mkdirSync(vscodeDir, { recursive: true });
    const modulePath = join(vscodeDir, "panel.js");
    writeFileSync(modulePath, "module.exports = {};\n");
    try {
      require(modulePath);
      assert.ok(require.cache[modulePath]);
      resetExtensionModules();
      assert.equal(require.cache[modulePath], undefined);
    } finally {
      delete require.cache[modulePath];
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
