// Reset-all (VS Code): command flow, layer rules, memento clearing, webview
// ack, quiesce, reload guarantees, package.json contribution.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createResetAllCommand, type ResetAllDeps } from "../src/vscode/resetAll.js";
import {
  readContributedConfigKeys,
  type ConfigInspection,
  type ConfigLayer,
  type ConfigPort,
  type ConfigScopeArg,
} from "../src/vscode/resetConfiguration.js";
import { RESET_PHRASE } from "../src/application/resetAll.js";
import { createRecordingLog } from "./support/recordingLog.js";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));

type Values = { global?: unknown; workspace?: unknown; folder?: Record<string, unknown> };

function fakeConfig(opts: {
  keys?: { key: string; scope: string }[];
  values?: Record<string, Values>;
  remote?: boolean;
  folders?: string[];
  /** Remote: first Global removal exposes a second (local) value. */
  remoteSecond?: Set<string>;
  failOn?: (key: string, layer: ConfigLayer) => Error | undefined;
}) {
  const values = opts.values ?? {};
  const updates: string[] = [];
  const port: ConfigPort & { updates: string[] } = {
    updates,
    keys: () => opts.keys ?? [{ key: "schaltpult.agents", scope: "window" }],
    inspect(key, scope?: ConfigScopeArg): ConfigInspection {
      const v = values[key] ?? {};
      return {
        globalValue: v.global,
        workspaceValue: v.workspace,
        workspaceFolderValue: scope?.resource === undefined ? undefined : v.folder?.[String(scope.resource)],
      };
    },
    async update(key, layer, scope) {
      const failure = opts.failOn?.(key, layer);
      updates.push(`${key}:${layer}${scope?.resource === undefined ? "" : `:${String(scope.resource)}`}`);
      if (failure) throw failure;
      const v = (values[key] ??= {});
      if (layer === "global") {
        if (opts.remoteSecond?.has(key)) opts.remoteSecond.delete(key); // remote copy removed, local remains
        else v.global = undefined;
      } else if (layer === "workspace") v.workspace = undefined;
      else if (v.folder && scope?.resource !== undefined) delete v.folder[String(scope.resource)];
    },
    folders: () => (opts.folders ?? []).map((n) => ({ name: n, resource: n })),
    isRemote: () => opts.remote === true,
    waitForChange: async () => {},
  };
  return port;
}

function memento(initial: Record<string, unknown>, failKey?: string) {
  const data = { ...initial };
  return {
    data,
    keys: () => Object.keys(data),
    update: async (k: string, v: undefined) => {
      if (k === failKey) throw new Error("memento boom");
      if (v === undefined) delete data[k];
    },
  };
}

function harness(over: Partial<ResetAllDeps> & { phrase?: string | undefined; config?: ConfigPort } = {}) {
  const events: string[] = [];
  const recording = createRecordingLog();
  const modals: string[] = [];
  let prompts = 0;
  const ws = memento({ a: 1, b: 2 });
  const gs = memento({ c: 3 });
  const deps: ResetAllDeps = {
    prompt: async () => { prompts += 1; return "phrase" in over ? over.phrase : RESET_PHRASE; },
    config: over.config ?? fakeConfig({ values: { "schaltpult.agents": { global: 1, workspace: 2 } } }),
    workspaceState: ws,
    globalState: gs,
    latchStores: () => { events.push("latch"); },
    drainStores: async () => { events.push("drain"); },
    setResetting: (on) => { events.push(`resetting:${on}`); },
    clearWebviewState: async () => { events.push("webview"); return "cleared"; },
    log: recording.log,
    showModalError: async (t) => { modals.push(t); },
    reloadWindow: async () => { events.push("reload"); },
    ...over,
  };
  delete (deps as Record<string, unknown>).phrase;
  return { deps, events, get logs(): string[] { return recording.lines(); }, modals, ws, gs, prompts: () => prompts, command: createResetAllCommand(deps) };
}

describe("resetAll VS Code command", () => {
  it("contributes the command, the palette entry and a non-navigation trailing overflow group", () => {
    const cmd = pkg.contributes.commands.find((c: { command: string }) => c.command === "schaltpult.resetAll");
    assert.equal(cmd.title, "Schaltpult: Reset Settings and State...");
    const menu = pkg.contributes.menus["view/title"].find((m: { command: string }) => m.command === "schaltpult.resetAll");
    assert.equal(menu.when, "view == schaltpult-sessions");
    assert.ok(menu.group.startsWith("z_reset") && !menu.group.startsWith("navigation"));
    // VS Code sorts groups by name and puts ungrouped items after every group, so the
    // reset entry is last only while each other entry of this view has an earlier group.
    for (const other of pkg.contributes.menus["view/title"] as { command: string; when: string; group?: string }[]) {
      if (other.when !== menu.when || other.command === menu.command) continue;
      assert.ok(other.group !== undefined && other.group < menu.group, `${other.command} must sort before the reset entry`);
    }
    assert.equal(pkg.contributes.menus.commandPalette?.some((m: { command: string; when?: string }) => m.command === "schaltpult.resetAll" && m.when === "false") ?? false, false);
  });

  it("reads configuration keys from packageJSON", () => {
    const keys = readContributedConfigKeys(pkg).map((k) => k.key);
    assert.ok(keys.includes("schaltpult.agents") && keys.includes("schaltpult.logTraffic") && keys.includes("schaltpult.logLevel"));
    assert.deepEqual(readContributedConfigKeys({ contributes: { configuration: [{ properties: { "x.a": { scope: "resource" } } }, { properties: { "x.b": {} } }] } }),
      [{ key: "x.a", scope: "resource" }, { key: "x.b", scope: "window" }]);
  });

  for (const bad of [undefined, "", "Yes, I want to reset", "yes, I want  to reset", " Yes, I want  to reset", "Yes, I want  to reset "]) {
    it(`mutates nothing and does not reload for ${JSON.stringify(bad)}`, async () => {
      const h = harness({ phrase: bad });
      await h.command();
      assert.deepEqual(h.events, []);
      assert.deepEqual(Object.keys(h.ws.data), ["a", "b"]);
      // the latch is released on cancel: a later invocation prompts again
      await h.command();
      assert.equal(h.prompts(), 2);
    });
  }

  it("a second invocation while the prompt is open opens no second prompt", async () => {
    let release!: (v: string) => void;
    let opened = 0;
    const h = harness({ prompt: () => { opened += 1; return new Promise<string>((r) => { release = r; }); } });
    const first = h.command();
    await h.command();
    assert.equal(opened, 1);
    release(RESET_PHRASE);
    await first;
    await h.command(); // after commit: never again
    assert.equal(opened, 1);
    assert.equal(h.events.filter((e) => e === "reload").length, 1);
  });

  it("exact phrase: latch, drain, quiesce, clear everything, reload once, no modal", async () => {
    const config = fakeConfig({ values: { "schaltpult.agents": { global: 1, workspace: 2 }, "schaltpult.logTraffic": { global: true } },
      keys: [{ key: "schaltpult.agents", scope: "window" }, { key: "schaltpult.logTraffic", scope: "window" }] });
    const h = harness({ config });
    await h.command();
    assert.deepEqual(h.events, ["latch", "drain", "resetting:true", "webview", "reload"]);
    assert.deepEqual(config.updates.sort(), ["schaltpult.agents:global", "schaltpult.agents:workspace", "schaltpult.logTraffic:global"]);
    assert.deepEqual(Object.keys(h.ws.data), []);
    assert.deepEqual(Object.keys(h.gs.data), []);
    assert.deepEqual(h.modals, []);
    assert.ok(h.logs[0].includes("completed"));
  });

  it("window-scoped keys never touch the folder layer; resource-scoped keys do", async () => {
    const config = fakeConfig({
      keys: [{ key: "k.window", scope: "window" }, { key: "k.res", scope: "resource" }],
      folders: ["f1"],
      values: { "k.window": { folder: { f1: 1 } }, "k.res": { folder: { f1: 1 } } },
    });
    const h = harness({ config });
    await h.command();
    assert.deepEqual(config.updates, ["k.res:folder:f1"]);
    assert.deepEqual(h.modals, []);
  });

  it("remote: a key in both user files is removed twice; the second removal is the repeat", async () => {
    const config = fakeConfig({ remote: true, values: { "schaltpult.agents": { global: 1 } }, remoteSecond: new Set(["schaltpult.agents"]) });
    const h = harness({ config });
    await h.command();
    assert.equal(config.updates.filter((u) => u.endsWith(":global")).length, 2);
    assert.deepEqual(h.modals, []);
  });

  it("non-remote windows remove Global once; a stuck value is a failure", async () => {
    const stuck = fakeConfig({ values: { "schaltpult.agents": { global: 1 } }, remoteSecond: new Set(["schaltpult.agents"]) });
    const h = harness({ config: stuck });
    await h.command();
    assert.equal(stuck.updates.length, 1);
    assert.equal(h.modals.length, 1);
    assert.equal(h.events.at(-1), "reload");
  });

  it("a policy-locked value is skipped, not failed", async () => {
    const config = fakeConfig({ values: { "schaltpult.agents": { global: 1 } }, failOn: () => new Error("cannot write: set by policy") });
    const h = harness({ config });
    await h.command();
    assert.deepEqual(h.modals, []);
    assert.ok(h.logs.some((l) => l.includes("skipped") && l.includes("policy")));
  });

  it("a rejected config update and a rejected memento clear: modal names both, independent clears continue, reload follows", async () => {
    const config = fakeConfig({ values: { "schaltpult.agents": { global: 1 } }, failOn: () => new Error("cfg boom") });
    const h = harness({ config });
    (h.deps.workspaceState as ReturnType<typeof memento>).update = async (k: string) => { if (k === "a") throw new Error("memento boom"); delete h.ws.data[k]; };
    const events = h.events;
    await h.command();
    assert.equal(h.modals.length, 1);
    assert.ok(h.modals[0].includes("schaltpult.agents") && h.modals[0].includes("workspaceState") && h.modals[0].includes("a"));
    assert.equal("b" in h.ws.data, false, "later keys still cleared");
    assert.equal(events.at(-1), "reload");
  });

  it("webview timeout/unavailable is non-fatal and logged", async () => {
    const h = harness({ clearWebviewState: async () => "timeout" });
    await h.command();
    assert.deepEqual(h.modals, []);
    assert.ok(h.logs.some((l) => l.includes("webview state not cleared")));
    assert.equal(h.events.at(-1), "reload");
  });

  it("a failing reload falls back to a modal error", async () => {
    const h = harness({ reloadWindow: async () => { throw new Error("no reload"); } });
    await h.command();
    assert.equal(h.modals.length, 1);
    assert.ok(h.modals[0].includes("Reload"));
  });

  it("a throwing latch still clears and reloads", async () => {
    const h = harness({ latchStores: () => { throw new Error("latch boom"); } });
    await h.command();
    assert.equal(h.events.at(-1), "reload");
    assert.equal(h.modals.length, 1);
  });

  it("copy states the scope honestly, including remote", async () => {
    let seen = "";
    let remoteSeen = "";
    await harness({ prompt: async (spec) => { seen = spec.prompt; return undefined; } }).command();
    await harness({ config: fakeConfig({ remote: true }), prompt: async (spec) => { remoteSeen = spec.prompt; return undefined; } }).command();
    assert.ok(seen.includes(RESET_PHRASE) && seen.includes("two spaces") && seen.includes("window reloads"));
    assert.ok(remoteSeen.includes("user settings on this computer and on the remote"));
  });

  it("validate: empty input has no message, wrong input has one, exact has none", async () => {
    let validate!: (v: string) => string | undefined;
    await harness({ prompt: async (spec) => { validate = spec.validate; return undefined; } }).command();
    assert.equal(validate(""), undefined);
    assert.ok(validate("nope"));
    assert.equal(validate(RESET_PHRASE), undefined);
  });
});
