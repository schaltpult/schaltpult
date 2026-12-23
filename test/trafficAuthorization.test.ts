// Traffic authorization (T-1-17/T-1-22, OBS-01): the effective schaltpult.logTraffic
// setting — not traffic-channel existence — authorizes frame appends. The
// activation-level tests load the freshly compiled extension through a
// controlled `vscode` import (self-contained stub; no mocking dependency).

import assert from "node:assert/strict";
import { spawnAgent } from "../src/connection/spawn.js";
import { connectTransport } from "../src/connection/transport.js";
import { client as makeClient } from "@agentclientprotocol/sdk/unstable";
import { initializeConnection } from "../src/connection/connection.js";
import {
  createLogChannels,
  createTrafficConfigHandler,
  type LogChannel,
  type LogChannels,
} from "../src/util/logging.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";

const CHILD_MOCK = "dist-test/test/child-mock.js";

// --- in-memory channels ------------------------------------------------------

type MemChannel = LogChannel & {
  lines: string[];
  shown: number;
  showArgs: Array<boolean | undefined>;
};

function memoryChannel(omitShow = false): MemChannel {
  const lines: string[] = [];
  const ch: MemChannel = {
    lines,
    shown: 0,
    showArgs: [],
    appendLine: (l: string) => lines.push(l),
  };
  if (!omitShow) {
    ch.show = (preserveFocus?: boolean) => {
      ch.shown += 1;
      ch.showArgs.push(preserveFocus);
    };
  }
  return ch;
}

function factoryLog(created: string[], byName: Map<string, MemChannel>) {
  return (name: string): LogChannel => {
    created.push(name);
    const ch = memoryChannel();
    byName.set(name, ch);
    return ch;
  };
}

function makeChannels(createChannel: (name: string) => LogChannel, logTraffic: boolean) {
  return createLogChannels({
    createChannel,
    logTraffic,
    logLevel: "info",
    now: () => new Date("2026-12-15T10:00:00.000Z"),
  });
}

// --- self-contained VS Code stub ---------------------------------------------

type StubConfig = { logTraffic: boolean; logLevel?: unknown; omitShow?: boolean };

function createVscodeStub(initial: StubConfig) {
  const settings: Record<string, unknown> = { logTraffic: initial.logTraffic, logLevel: initial.logLevel };
  const byName = new Map<string, MemChannel>();
  const created: string[] = [];
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  const configListeners: Array<(e: { affectsConfiguration(s: string): boolean }) => void> = [];
  const state = {
    warningResponses: [] as (string | undefined)[],
    warningPrompts: [] as string[],
    /** Optional hook run inside `update` after listeners fire (race injection). */
    afterUpdate: undefined as undefined | (() => void),
  };

  const fireConfig = (section: string): void => {
    for (const cb of configListeners) cb({ affectsConfiguration: (s) => s === section });
  };

  const vscodeApi: Record<string, unknown> = {
  EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    ConfigurationTarget: { Global: 1 },
    Uri: { joinPath: (..._parts: unknown[]) => ({ toString: () => "" }) },
    workspace: {
      registerFileSystemProvider: () => ({ dispose: () => undefined }),
      onDidCloseTextDocument: () => ({ dispose: () => undefined }),
      registerTextDocumentContentProvider: () => ({ dispose: () => undefined }),
      isTrusted: true,
      workspaceFolders: undefined,
      getConfiguration: () => ({
        get: (key: string) => settings[key],
        update: async (key: string, value: unknown) => {
          settings[key] = value;
          fireConfig(`schaltpult.${key}`);
          state.afterUpdate?.();
        },
      }),
      onDidChangeConfiguration: (cb: (e: { affectsConfiguration(s: string): boolean }) => void) => {
        configListeners.push(cb);
        return { dispose: () => undefined };
      },
      onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
    },
    env: { createTelemetryLogger: () => ({ logUsage: () => undefined, logError: () => undefined }) },
    window: {
      createOutputChannel: (name: string) => {
        const ch = memoryChannel(initial.omitShow);
        created.push(name);
        byName.set(name, ch);
        return ch;
      },
      showWarningMessage: async (message: string, ...items: string[]) => {
        state.warningPrompts.push(message);
        void items;
        return state.warningResponses.shift();
      },
      showWorkspaceFolderPick: async () => undefined,
      showOpenDialog: async () => undefined,
      onDidCloseTerminal: () => ({ dispose: () => undefined }),
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
      registerWebviewViewProvider: (_id: string) => ({ dispose: () => undefined }),
      createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }),
    },
    commands: {
      registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => {
        commands.set(id, cb);
        return { dispose: () => undefined };
      },
      executeCommand: async () => undefined,
    },
  };

  const context = {
    subscriptions: [] as unknown[],
    extension: { packageJSON: { version: "0.0.0-test" } },
    workspaceState: {
      store: new Map<string, unknown>(),
      get(key: string) {
        return this.store.get(key);
      },
      async update(key: string, value: unknown) {
        this.store.set(key, value);
      },
    },
  };

  return { settings, byName, created, commands, configListeners, state, fireConfig, vscodeApi, context };
}

// --- compiled-extension loader with a controlled `vscode` import -------------

type ExtensionModule = {
  activate(context: unknown): void;
  __logChannelsForTest(): LogChannels | undefined;
};

function loadCompiledExtension(initial: StubConfig): ReturnType<typeof createVscodeStub> & { ext: ExtensionModule } {
  const stub = createVscodeStub(initial);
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

function trafficOf(byName: Map<string, MemChannel>): MemChannel {
  const ch = byName.get("Schaltpult Traffic");
  assert.ok(ch, "Schaltpult Traffic channel must exist");
  return ch;
}

function schaltpultLines(byName: Map<string, MemChannel>): string[] {
  const ch = byName.get("Schaltpult");
  assert.ok(ch, "Schaltpult channel must exist");
  return ch.lines;
}

const ISO_LEVEL = (level: string, body: string): RegExp =>
  new RegExp(`^\\d{4}-\\d{2}-\\d{2}T\\S+Z \\[${level}\\] ${body}$`);

describe("traffic authorization", () => {
  it("suppresses the retained tap in both directions immediately after the production config disable callback", () => {
    const created: string[] = [];
    const byName = new Map<string, MemChannel>();
    const channels = makeChannels(factoryLog(created, byName), true);
    const onConfig = createTrafficConfigHandler(channels);

    channels.tap("client->agent", "logged-before-disable");
    const traffic = trafficOf(byName);
    const before = traffic.lines.length;
    assert.ok(before >= 1, "frame before disable must be logged");

    onConfig(false);
    // Frames observed in the same tick as the callback must not be appended.
    channels.tap("client->agent", "leak-out");
    channels.tap("agent->client", "leak-in");
    assert.strictEqual(
      traffic.lines.length,
      before,
      `disabled frames leaked: ${traffic.lines.slice(before).join(" | ")}`,
    );

    // Permission, not channel lifetime: re-enable resumes on the SAME channel.
    onConfig(true);
    assert.strictEqual(byName.get("Schaltpult Traffic"), traffic, "channel must not be recreated");
    assert.strictEqual(created.filter((n) => n === "Schaltpult Traffic").length, 1);
    channels.tap("agent->client", "resumed");
    assert.deepStrictEqual(traffic.lines.slice(before), ["RAW resumed"]);
  });

  it("activation: the actually registered configuration callback disables the retained tap immediately", () => {
    const { byName, created, ext, fireConfig, settings } = loadCompiledExtension({ logTraffic: true });
    assert.ok(
      typeof ext.__logChannelsForTest === "function",
      "activation must expose its LogChannels for this authorization test",
    );
    const channels = ext.__logChannelsForTest();
    assert.ok(channels, "activation must have created channels");
    const traffic = trafficOf(byName);
    const before = traffic.lines.length;

    // Flip the setting through the stub: this fires the activation-registered
    // onDidChangeConfiguration listener synchronously.
    settings.logTraffic = false;
    fireConfig("schaltpult.logTraffic");

    channels.tap("client->agent", "post-disable-out");
    channels.tap("agent->client", "post-disable-in");
    assert.strictEqual(
      traffic.lines.length,
      before,
      `activation callback failed to suppress: ${traffic.lines.slice(before).join(" | ")}`,
    );
    // Client off-status logging is distinguishable from forbidden frames.
    const off = byName.get("Schaltpult")!.lines.filter((l) => l.endsWith("[info] traffic logging off"));
    assert.strictEqual(off.length, 1);
    assert.match(off[0]!, /^\d{4}-\d{2}-\d{2}T\S+Z \[info\] traffic logging off$/);
    // No channel disposal/recreation was used as authorization.
    assert.strictEqual(created.filter((n) => n === "Schaltpult Traffic").length, 1);
  });

  it("activation: enabling through configuration creates and reveals the channel lazily, then resumes logging on it", () => {
    const { byName, created, ext, fireConfig, settings } = loadCompiledExtension({ logTraffic: false });
    const channels = ext.__logChannelsForTest()!;
    assert.ok(!byName.has("Schaltpult Traffic"), "no traffic channel before enabling");

    channels.tap("client->agent", "never-authorized");
    assert.ok(!byName.has("Schaltpult Traffic"), "tap must not create a channel while unauthorized");

    settings.logTraffic = true;
    fireConfig("schaltpult.logTraffic");
    const traffic = trafficOf(byName);
    assert.ok(traffic.shown >= 1, "enabling via config reveals the channel");
    assert.ok(/sensitive/i.test(traffic.lines[0] ?? ""), "first line is the sensitivity warning");
    channels.tap("agent->client", "now-authorized");
    assert.deepStrictEqual(traffic.lines.slice(1), ["RAW now-authorized"]);
    assert.strictEqual(created.filter((n) => n === "Schaltpult Traffic").length, 1);
  });

  it("activation: false/true/false cycles reuse one channel with one warning and no off frames on re-enable", () => {
    const { byName, created, ext, fireConfig, settings } = loadCompiledExtension({ logTraffic: true });
    const channels = ext.__logChannelsForTest()!;
    const traffic = trafficOf(byName);
    const set = (v: boolean) => {
      settings.logTraffic = v;
      fireConfig("schaltpult.logTraffic");
    };

    set(false);
    channels.tap("client->agent", "off-1");
    set(true);
    channels.tap("agent->client", "on-1");
    set(false);
    set(false);
    channels.tap("client->agent", "off-2");
    set(true);
    channels.tap("agent->client", "on-2");

    assert.deepStrictEqual(traffic.lines.slice(1), ["RAW on-1", "RAW on-2"]);
    assert.strictEqual(created.filter((n) => n === "Schaltpult Traffic").length, 1);
    assert.strictEqual(traffic.lines.filter((l) => /sensitive/i.test(l)).length, 1);
    assert.strictEqual(
      byName.get("Schaltpult")!.lines.filter((l) => l.endsWith("[info] traffic logging off")).length,
      3,
    );
  });

  it("Show Protocol Traffic decline creates no authorization, no channel and leaves the setting unchanged", async () => {
    const { byName, created, commands, state, settings } = loadCompiledExtension({ logTraffic: false });
    state.warningResponses.push("Cancel");
    const showTraffic = commands.get("schaltpult.showTraffic")!;
    await showTraffic();

    assert.strictEqual(settings.logTraffic, false, "setting unchanged after decline");
    assert.ok(!byName.has("Schaltpult Traffic"), "no traffic channel after decline");
    assert.strictEqual(created.filter((n) => n === "Schaltpult Traffic").length, 0);
    assert.strictEqual(state.warningPrompts.length, 1, "consent warning shown once");
    assert.ok(/sensitive/i.test(state.warningPrompts[0] ?? ""));
  });

  it("Show Protocol Traffic accept enables, reveals exactly once and resumes logging (no double show)", async () => {
    const { byName, ext, commands, state, settings } = loadCompiledExtension({ logTraffic: false });
    state.warningResponses.push("Enable & Show");
    await commands.get("schaltpult.showTraffic")!();

    assert.strictEqual(settings.logTraffic, true, "setting persisted");
    const traffic = trafficOf(byName);
    assert.strictEqual(traffic.shown, 1, "config listener shows; command must not double-show");
    assert.strictEqual(traffic.lines.filter((l) => /sensitive/i.test(l)).length, 1);
    const channels = ext.__logChannelsForTest()!;
    channels.tap("agent->client", "authorized");
    assert.deepStrictEqual(traffic.lines.slice(1), ["RAW authorized"]);
  });

  it("Show Protocol Traffic with logging already enabled shows the channel exactly once", async () => {
    const { byName, commands } = loadCompiledExtension({ logTraffic: true });
    const traffic = trafficOf(byName);
    assert.strictEqual(traffic.shown, 0, "activation does not reveal");
    await commands.get("schaltpult.showTraffic")!();
    assert.strictEqual(traffic.shown, 1);
    assert.strictEqual(traffic.lines.filter((l) => /sensitive/i.test(l)).length, 1);
  });

  it("a concurrent disable during the pending showTraffic update wins over the awaited command step", async () => {
    const { byName, commands, state, settings, ext, fireConfig } = loadCompiledExtension({ logTraffic: false });
    state.warningResponses.push("Enable & Show");
    // Injected inside config().update after the enable listeners fire: the
    // user (or another window) flips the setting back off before the awaited
    // update resolves in the command.
    state.afterUpdate = () => {
      settings.logTraffic = false;
      fireConfig("schaltpult.logTraffic");
    };
    await commands.get("schaltpult.showTraffic")!();

    assert.strictEqual(settings.logTraffic, false, "effective false wins");
    const traffic = trafficOf(byName); // created by the enable listener before the disable
    assert.strictEqual(traffic.shown, 1, "no extra reveal from the resumed command");
    assert.strictEqual(traffic.lines.length, 1, "warning only — no frames authorized");
    assert.ok(!ext.__logChannelsForTest()!.isTrafficEnabled(), "logging stays unauthorized");
  });

  it("unrelated configuration events do not touch traffic channels or permission", () => {
    const { byName, ext, fireConfig } = loadCompiledExtension({ logTraffic: false });
    fireConfig("schaltpult.defaultWorkingDirectory");
    fireConfig("schaltpult.agents");
    assert.ok(!byName.has("Schaltpult Traffic"));
    assert.ok(!ext.__logChannelsForTest()!.isTrafficEnabled());
    assert.deepStrictEqual(byName.get("Schaltpult")!.lines.filter((l) => l.includes("traffic")), []);
  });

  it("spawn/initialize diagnostics never contain synthetic env sentinels; a frame carrying one is logged only when traffic is on", async function () {
    this.timeout(10000);
    const SENTINEL_BASE = "SENTINEL-BASE-9f1c";
    const SENTINEL_RECIPE = "SENTINEL-AGENT_DEFINITION-7e3a";

    // Negative control: full real handshake through the production seams —
    // spawn, transport tap and initialize diagnostics.
    const created: string[] = [];
    const byName = new Map<string, MemChannel>();
    const channels = makeChannels(factoryLog(created, byName), true);
    const child = spawnAgent(
      { command: process.execPath, args: [CHILD_MOCK], env: { SENTINEL_RECIPE_ENV: SENTINEL_RECIPE } },
      process.cwd(),
      { baseEnv: { ...process.env, MOCK_SCRIPT: "acp", SENTINEL_BASE_ENV: SENTINEL_BASE } },
    );
    try {
      const conn = makeClient({ name: "sentinel-test" }).connect(connectTransport(child.child, channels.tap));
      const init = await initializeConnection(conn, { logLine: (l) => channels.log.info(l) }, TEST_CLIENT_VERSION);
      assert.strictEqual(init.agentInfo?.name, "child-mock");
      conn.close();
    } finally {
      await child.kill().catch(() => {});
    }

    const diagnostics = [...byName.get("Schaltpult")!.lines, ...trafficOf(byName).lines].join("\n");
    assert.ok(!diagnostics.includes(SENTINEL_BASE), `base-env sentinel leaked into diagnostics`);
    assert.ok(!diagnostics.includes(SENTINEL_RECIPE), `agentDefinition-env sentinel leaked into diagnostics`);

    // Positive control (non-vacuous; not a redaction feature): when the agent
    // itself puts a base-env value into a frame, the opted-in traffic channel
    // logs it verbatim, and the disabled one does not log anything.
    const spawnEcho = (channels2: LogChannels) =>
      spawnAgent(
        { command: process.execPath, args: [CHILD_MOCK] },
        process.cwd(),
        { baseEnv: { ...process.env, MOCK_SCRIPT: "env-echo", SENTINEL_BASE_ENV: SENTINEL_BASE } },
      );
    const createdOn: string[] = [];
    const byNameOn = new Map<string, MemChannel>();
    const on = makeChannels(factoryLog(createdOn, byNameOn), true);
    const echoOn = spawnEcho(on);
    try {
      makeClient({ name: "sentinel-test" }).connect(connectTransport(echoOn.child, on.tap));
      await echoOn.exited;
      await new Promise((r) => setTimeout(r, 50));
      assert.ok(trafficOf(byNameOn).lines.join("\n").includes(SENTINEL_BASE), "enabled tap must observe the frame");
    } finally {
      await echoOn.kill().catch(() => {});
    }

    const createdOff: string[] = [];
    const byNameOff = new Map<string, MemChannel>();
    const off = makeChannels(factoryLog(createdOff, byNameOff), false);
    const echoOff = spawnEcho(off);
    try {
      makeClient({ name: "sentinel-test" }).connect(connectTransport(echoOff.child, off.tap));
      await echoOff.exited;
      await new Promise((r) => setTimeout(r, 50));
      assert.ok(!byNameOff.has("Schaltpult Traffic"), "disabled tap creates no channel");
      assert.deepStrictEqual(byNameOff.get("Schaltpult")!.lines, []);
    } finally {
      await echoOff.kill().catch(() => {});
    }
  });

  it("activation: an initial logLevel of error writes the banner and errors but suppresses info, warn and debug", () => {
    const { byName, ext } = loadCompiledExtension({ logTraffic: false, logLevel: "error" });
    const channels = ext.__logChannelsForTest()!;
    assert.strictEqual(channels.log.level(), "error");
    const lines = schaltpultLines(byName);
    assert.ok(
      lines.some((l) => ISO_LEVEL("info", "Schaltpult 0\\.0\\.0-test").test(l)),
      "the version banner is always written even at level error",
    );
    channels.log.info("hidden-info");
    channels.log.warn("hidden-warn");
    channels.log.debug("hidden-debug");
    assert.strictEqual(lines.filter((l) => l.includes("hidden-")).length, 0);
    channels.log.error("visible-error");
    const errors = lines.filter((l) => l.includes("visible-error"));
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0]!, ISO_LEVEL("error", "visible-error"));
  });

  it("activation: an invalid configured logLevel starts at info with a warn diagnostic and no change line", () => {
    const { byName, ext } = loadCompiledExtension({ logTraffic: false, logLevel: "DEBUG" });
    const channels = ext.__logChannelsForTest()!;
    assert.strictEqual(channels.log.level(), "info");
    const lines = schaltpultLines(byName);
    assert.ok(lines.some((l) => /^\d{4}-\d{2}-\d{2}T\S+Z \[warn\] logLevel must be one of/.test(l)));
    assert.strictEqual(lines.filter((l) => l.includes("log level set to")).length, 0);
  });

  it("activation: a live logLevel change applies immediately and logs one change line only when the level changed", () => {
    const { byName, ext, fireConfig, settings } = loadCompiledExtension({ logTraffic: false });
    const channels = ext.__logChannelsForTest()!;
    assert.strictEqual(channels.log.level(), "info");
    const lines = schaltpultLines(byName);
    const changes = () => lines.filter((l) => l.includes("[info] log level set to "));

    settings.logLevel = "debug";
    fireConfig("schaltpult.logLevel");
    assert.strictEqual(channels.log.level(), "debug");
    assert.strictEqual(changes().length, 1);
    assert.match(changes()[0]!, ISO_LEVEL("info", "log level set to debug"));
    channels.log.debug("now-visible");
    assert.ok(lines.some((l) => ISO_LEVEL("debug", "now-visible").test(l)));

    settings.logLevel = "debug";
    fireConfig("schaltpult.logLevel");
    assert.strictEqual(changes().length, 1, "unchanged level writes no change line");

    settings.logLevel = "error";
    fireConfig("schaltpult.logLevel");
    assert.strictEqual(channels.log.level(), "error");
    assert.strictEqual(changes().length, 2);
    assert.match(changes()[1]!, ISO_LEVEL("info", "log level set to error"));
  });

  it("activation: an invalid logLevel falls back to info with a warn diagnostic and no change line when already info", () => {
    const { byName, ext, fireConfig, settings } = loadCompiledExtension({ logTraffic: false });
    const channels = ext.__logChannelsForTest()!;
    const lines = schaltpultLines(byName);
    for (const invalid of ["DEBUG", 7]) {
      settings.logLevel = invalid;
      fireConfig("schaltpult.logLevel");
      assert.strictEqual(channels.log.level(), "info");
    }
    assert.strictEqual(lines.filter((l) => l.includes("log level set to")).length, 0);
    const diagnostics = lines.filter((l) => /^\d{4}-\d{2}-\d{2}T\S+Z \[warn\] logLevel must be one of/.test(l));
    assert.strictEqual(diagnostics.length, 2);
    assert.match(diagnostics[0]!, /got "DEBUG"/);
    assert.match(diagnostics[1]!, /got 7/);
  });

  it("activation: an invalid logLevel while at error applies info first so the warn diagnostic is visible", () => {
    const { byName, ext, fireConfig, settings } = loadCompiledExtension({ logTraffic: false, logLevel: "error" });
    const channels = ext.__logChannelsForTest()!;
    const lines = schaltpultLines(byName);
    settings.logLevel = "DEBUG";
    fireConfig("schaltpult.logLevel");
    assert.strictEqual(channels.log.level(), "info");
    assert.ok(lines.some((l) => /^\d{4}-\d{2}-\d{2}T\S+Z \[warn\] logLevel must be one of/.test(l)));
    const changes = lines.filter((l) => l.includes("[info] log level set to "));
    assert.strictEqual(changes.length, 1);
    assert.match(changes[0]!, ISO_LEVEL("info", "log level set to info"));
  });

  it("activation: traffic logging is independent of the log level and logTraffic does not change the level", () => {
    const { byName, ext, fireConfig, settings } = loadCompiledExtension({ logTraffic: true, logLevel: "error" });
    const channels = ext.__logChannelsForTest()!;
    const traffic = trafficOf(byName);
    const mainLines = schaltpultLines(byName);

    const before = traffic.lines.length;
    channels.tap("client->agent", "level-error-frame");
    assert.deepStrictEqual(traffic.lines.slice(before), ["RAW level-error-frame"]);

    settings.logTraffic = false;
    fireConfig("schaltpult.logTraffic");
    assert.strictEqual(channels.log.level(), "error", "toggling logTraffic leaves the level alone");
    assert.strictEqual(mainLines.filter((l) => l.includes("log level set to")).length, 0);
    assert.strictEqual(
      mainLines.filter((l) => l.includes("traffic logging off")).length,
      0,
      "the info off-status line is filtered at level error",
    );
    const offAt = traffic.lines.length;
    channels.tap("client->agent", "suppressed-frame");
    assert.strictEqual(traffic.lines.length, offAt);

    settings.logTraffic = true;
    fireConfig("schaltpult.logTraffic");
    channels.tap("client->agent", "reenabled-frame");
    assert.deepStrictEqual(traffic.lines.slice(offAt), ["RAW reenabled-frame"]);
    assert.strictEqual(channels.log.level(), "error");

    settings.logLevel = "debug";
    fireConfig("schaltpult.logLevel");
    assert.strictEqual(channels.log.level(), "debug");
    channels.tap("client->agent", "after-level-change");
    assert.deepStrictEqual(traffic.lines.slice(-1), ["RAW after-level-change"]);
  });

  it("activation: schaltpult.showLog reveals the Schaltpult channel without revealing traffic", () => {
    const { byName, commands } = loadCompiledExtension({ logTraffic: true });
    const main = byName.get("Schaltpult")!;
    const traffic = trafficOf(byName);
    assert.strictEqual(main.shown, 0, "activation does not reveal the main channel");
    assert.strictEqual(traffic.shown, 0, "activation does not reveal traffic");
    commands.get("schaltpult.showLog")!();
    assert.strictEqual(main.shown, 1, "showLog reveals the main channel");
    assert.deepStrictEqual(main.showArgs, [undefined]);
    assert.strictEqual(traffic.shown, 0, "showLog must not reveal the traffic channel");
  });

  it("activation: schaltpult.showLog tolerates an output channel without show", () => {
    const { byName, commands } = loadCompiledExtension({ logTraffic: false, omitShow: true });
    const main = byName.get("Schaltpult")!;
    assert.strictEqual(main.show, undefined);
    assert.doesNotThrow(() => commands.get("schaltpult.showLog")!());
  });
});
