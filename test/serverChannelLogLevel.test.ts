import assert from "node:assert/strict";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";
import { connectClient, type WsClient } from "./support/wsClient.js";
import { loginCookie, selectProjectId } from "./support/standaloneApi.js";
import { tempDirs } from "./support/tempDir.js";
import { settingsEntryRevision } from "../src/server/settings.js";

const dirs = tempDirs();

afterEach(() => dirs.cleanup());

// Levelled server log: the stored global setting applies after load and after
// any successful global write, once per server regardless of connected tabs.
describe("standalone channel: server log level", () => {
  function captureConsoleError(): { lines: string[]; restore(): void } {
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { lines.push(args.map(value => String(value)).join(" ")); };
    return { lines, restore: () => { console.error = original; } };
  }

  async function boot(configDir: string, stateDir: string) {
    const runtime = await startStandalone({ port: 0, config: { kind: "path", path: join(configDir, "agents.json") }, stateDir });
    const origin = new URL(runtime.url).origin;
    const cookie = await loginCookie(origin, runtime.url);
    const selectProject = (directory: string): Promise<string> => selectProjectId(origin, cookie, directory);
    return { runtime, origin, cookie, selectProject };
  }

  const changeLines = (lines: string[]): string[] => lines.filter(line => line.includes("log level set to"));

  it("a saved global logLevel applies silently after load and filters warnings", async function () {
    this.timeout(15000);
    const configDir = await dirs.dir("acp-level-config-");
    const stateDir = await dirs.dir("acp-level-state-");
    await writeFile(join(configDir, "settings.json"), JSON.stringify({
      version: 1,
      settings: { logLevel: "error" },
    }), "utf8");
    const captured = captureConsoleError();
    let server: Awaited<ReturnType<typeof boot>> | undefined;
    let view: WsClient | undefined;
    try {
      server = await boot(configDir, stateDir);
      view = await connectClient(server.origin, server.cookie);
      view.send({ command: "settings/save", scope: "global", key: "future", value: true, expectedRevision: null });
      await view.sync();
      assert.equal(changeLines(captured.lines).length, 0, "the initial apply writes no change line");
      assert.equal(captured.lines.some(line => line.includes("channel: refused command")), false, "warn is filtered at saved level error");

      view.send({
        command: "settings/save",
        scope: "global",
        key: "logLevel",
        value: "info",
        expectedRevision: settingsEntryRevision("logLevel", "error"),
      });
      await view.waitFor(frame => frame.t === "settings/saved", "frame");
      await view.sync();
      assert.equal(changeLines(captured.lines).length, 1);
      assert.match(changeLines(captured.lines)[0]!, /^\S+ \[info\] log level set to info$/);
      view.send({ command: "settings/save", scope: "global", key: "future", value: true, expectedRevision: null });
      await view.sync();
      assert.equal(captured.lines.some(line => line.includes("channel: refused command")), true, "warn is visible at info");
    } finally {
      view?.terminate();
      await server?.runtime.dispose();
      captured.restore();
    }
  });

  it("applies global logLevel saves and removes live with one change line across tabs", async function () {
    this.timeout(15000);
    const configDir = await dirs.dir("acp-level-config-");
    const stateDir = await dirs.dir("acp-level-state-");
    const captured = captureConsoleError();
    let server: Awaited<ReturnType<typeof boot>> | undefined;
    let first: WsClient | undefined;
    let second: WsClient | undefined;
    try {
      server = await boot(configDir, stateDir);
      const projectDir = await realpath(await dirs.dir("acp-level-project-"));
      const projectId = await server.selectProject(projectDir);
      first = await connectClient(server.origin, server.cookie);
      second = await connectClient(server.origin, server.cookie);
      for (const view of [first, second]) {
        view.send({ command: "settings/read", projectId });
        await view.waitFor(frame => frame.t === "settings/management", "frame");
      }
      first.send({ command: "settings/save", scope: "global", key: "logLevel", value: "debug", expectedRevision: null });
      const savedDebug = await first.waitFor(frame => frame.t === "settings/saved" && frame.key === "logLevel", "frame");
      await second.waitFor(frame => frame.t === "settings/effective" && Array.isArray(frame.changed) && frame.changed.includes("logLevel"), "frame");
      await first.sync();
      assert.equal(changeLines(captured.lines).length, 1, "one change line regardless of tabs");
      assert.match(changeLines(captured.lines)[0]!, /^\S+ \[info\] log level set to debug$/);

      first.send({
        command: "settings/save",
        scope: "global",
        key: "logLevel",
        value: "debug",
        expectedRevision: savedDebug.entryRevision,
      });
      await first.sync();
      assert.equal(changeLines(captured.lines).length, 1, "saving the same effective level writes no change line");

      first.send({
        command: "settings/remove",
        scope: "global",
        key: "logLevel",
        expectedRevision: savedDebug.entryRevision,
      });
      await first.waitFor(frame => frame.t === "settings/removed" && frame.key === "logLevel", "frame");
      await first.sync();
      assert.equal(changeLines(captured.lines).length, 2);
      assert.match(changeLines(captured.lines)[1]!, /^\S+ \[info\] log level set to info$/);
    } finally {
      first?.terminate();
      second?.terminate();
      await server?.runtime.dispose();
      captured.restore();
    }
  });

  it("applies a hand-edited logLevel even when the global write itself is refused as stale", async function () {
    this.timeout(15000);
    const configDir = await dirs.dir("acp-level-config-");
    const stateDir = await dirs.dir("acp-level-state-");
    const captured = captureConsoleError();
    let server: Awaited<ReturnType<typeof boot>> | undefined;
    let view: WsClient | undefined;
    try {
      server = await boot(configDir, stateDir);
      view = await connectClient(server.origin, server.cookie);
      await writeFile(join(configDir, "settings.json"), JSON.stringify({ version: 1, settings: { logLevel: "error" } }), "utf8");
      view.send({ command: "settings/save", scope: "global", key: "inactivityWarningSeconds", value: 60, expectedRevision: "stale-revision" });
      await view.waitFor(frame => typeof frame.t === "string" && frame.t.startsWith("settings/") && frame.t !== "settings/effective" && frame.t !== "settings/saved", "frame");
      await view.sync();
      assert.equal(view.frames.some(frame => frame.t === "settings/saved"), false, "the write was refused");
      assert.equal(changeLines(captured.lines).length, 1, "the refreshed level applies despite the refusal");
      assert.match(changeLines(captured.lines)[0]!, /^\S+ \[info\] log level set to error$/);
    } finally {
      view?.terminate();
      await server?.runtime.dispose();
      captured.restore();
    }
  });

  it("refuses project-scoped logLevel save and remove", async function () {
    this.timeout(15000);
    const configDir = await dirs.dir("acp-level-config-");
    const stateDir = await dirs.dir("acp-level-state-");
    const projectDir = await realpath(await dirs.dir("acp-level-project-"));
    const captured = captureConsoleError();
    let server: Awaited<ReturnType<typeof boot>> | undefined;
    let view: WsClient | undefined;
    try {
      server = await boot(configDir, stateDir);
      const projectId = await server.selectProject(projectDir);
      view = await connectClient(server.origin, server.cookie);
      view.send({ command: "settings/read", projectId });
      await view.waitFor(frame => frame.t === "settings/management", "frame");

      view.send({ command: "settings/save", projectId, scope: "project", key: "logLevel", value: "debug", expectedRevision: null });
      view.send({ command: "settings/remove", projectId, scope: "project", key: "logLevel", expectedRevision: null });
      await view.sync();
      assert.equal(view.frames.some(frame => frame.t === "settings/saved" || frame.t === "settings/removed"), false);
      const refusals = captured.lines.filter(line => line.includes("channel: refused command"));
      assert.equal(refusals.length, 2, JSON.stringify(captured.lines));
      assert.equal(refusals.every(line => line.includes("does not allow logLevel in the project scope")), true);
      await assert.rejects(readFile(join(stateDir, "configuration.json"), "utf8"), { code: "ENOENT" });
      await assert.rejects(readFile(join(configDir, "settings.json"), "utf8"), { code: "ENOENT" });
    } finally {
      view?.terminate();
      await server?.runtime.dispose();
      captured.restore();
    }
  });

  it("a hand-edited invalid logLevel warns after the fallback level applies, once across saves", async function () {
    this.timeout(15000);
    const configDir = await dirs.dir("acp-level-config-");
    const stateDir = await dirs.dir("acp-level-state-");
    await writeFile(join(configDir, "settings.json"), JSON.stringify({
      version: 1,
      settings: { logLevel: "error" },
    }), "utf8");
    const captured = captureConsoleError();
    let server: Awaited<ReturnType<typeof boot>> | undefined;
    let view: WsClient | undefined;
    try {
      server = await boot(configDir, stateDir);
      view = await connectClient(server.origin, server.cookie);
      await writeFile(join(configDir, "settings.json"), JSON.stringify({
        version: 1,
        settings: { logLevel: "verbose" },
      }), "utf8");

      view.send({ command: "settings/save", scope: "global", key: "inactivityWarningSeconds", value: 60, expectedRevision: null });
      await view.waitFor(frame => frame.t === "settings/saved", "frame");
      await view.sync();
      const warnings = captured.lines.filter(line => line.includes("settings.logLevel must be one of"));
      assert.equal(warnings.length, 1, JSON.stringify(captured.lines));
      assert.match(warnings[0]!, /^\S+ \[warn\] .*settings\.logLevel must be one of/);
      const changes = changeLines(captured.lines);
      assert.equal(changes.length, 1, JSON.stringify(captured.lines));
      assert.match(changes[0]!, /^\S+ \[info\] log level set to info$/);
      assert.ok(captured.lines.indexOf(warnings[0]!) < captured.lines.indexOf(changes[0]!), "diagnostic precedes the change line");

      view.send({ command: "settings/save", scope: "global", key: "autoApprovePermissions", value: "ask", expectedRevision: null });
      await view.waitFor(frame => frame.t === "settings/saved", "frame");
      await view.sync();
      assert.equal(captured.lines.filter(line => line.includes("settings.logLevel must be one of")).length, 1, "diagnostic is not repeated");
      assert.equal(changeLines(captured.lines).length, 1, "no second change line");
    } finally {
      view?.terminate();
      await server?.runtime.dispose();
      captured.restore();
    }
  });
});
