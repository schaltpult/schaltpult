// The real process on a real pseudo-terminal: it starts its own server, and
// every way out leaves a usable terminal and no server behind.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RESET_PHRASE } from "../src/wire/resetPhrase.js";
import { pastGuard } from "./support/tuiHarness.js";
import { waitForAsync } from "./support/waitFor.js";
import { observationWindow } from "./support/ticks.js";
import { ptyMain, ptyTuiEnv, spawnPtyTui, type PtyTui } from "./support/pty.js";

/** Processes started with this state directory: `pid -> command line`. */
async function processesOf(stateDir: string): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const environ = await readFile(`/proc/${name}/environ`, "utf8");
      if (environ.includes(`SCHALTPULT_STATE_DIR=${stateDir}\0`)) found.set(Number(name), (await readFile(`/proc/${name}/cmdline`, "utf8")).replaceAll("\0", " "));
    } catch { /* It ended, or it is not ours. */ }
  }
  return found;
}

(process.platform === "linux" ? describe : describe.skip)("terminal client process", function () {
  this.timeout(60_000);
  let stateDir: string;
  let pty: PtyTui;
  /** Never the developer's own: the tests below reset the app. */
  const configPath = (): string => join(stateDir, "agents.json");
  const output = (): string => pty.output();

  const spawnTui = (args?: string, env?: Record<string, string>): PtyTui =>
    spawnPtyTui({ stateDir, config: configPath(), ...(args === undefined ? {} : { args }), ...(env === undefined ? {} : { env }) });
  const freshStateDir = (): Promise<string> => mkdtemp(join(tmpdir(), "schaltpult-tui-"));

  beforeEach(async () => {
    stateDir = await freshStateDir();
    pty = spawnTui();
  });
  afterEach(async () => {
    pty.child.kill("SIGKILL");
    for (const pid of (await processesOf(stateDir)).keys()) {
      try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    }
    await rm(stateDir, { recursive: true, force: true, maxRetries: 5 });
  });

  const pidOf = async (part: string): Promise<number> => {
    for (const [pid, command] of await processesOf(stateDir)) if (command.startsWith(process.execPath) && command.includes(part)) return pid;
    throw new Error(`no process ${part}`);
  };
  const until = (ready: () => boolean | Promise<boolean>, what: string | (() => string), timeoutMs = 25_000): Promise<void> =>
    waitForAsync(ready, what, timeoutMs);
  const ready = (): Promise<void> => pty.waitFor(text => text.includes("Choose a project"), () => `the project list; got ${JSON.stringify(output().slice(-600))}`);
  const waitText = (predicate: (text: string) => boolean, what: () => string): Promise<void> => pty.waitFor(predicate, what);
  const gone = (): Promise<void> => {
    let left = "";
    return until(async () => {
      const all = await processesOf(stateDir);
      left = [...all.values()].join("; ");
      return all.size === 0;
    }, () => `the processes to end; left: ${left}`);
  };
  const restored = (): void => {
    const last = (on: string, off: string): void => assert.ok(output().lastIndexOf(off) > output().lastIndexOf(on), `${JSON.stringify(off)} must follow ${JSON.stringify(on)}`);
    last("\x1b[?1049h", "\x1b[?1049l");
    last("\x1b[?25l", "\x1b[?25h");
    last("\x1b[?1006h", "\x1b[?1006l");
    last("\x1b[?2004h", "\x1b[?2004l");
  };

  it("quits on Ctrl+C twice, and the login link appears nowhere", async () => {
    await ready();
    pty.write("\x03");
    await waitText(text => text.includes("Press Ctrl+C again"), () => "the question");
    pty.write("\x03");
    await gone();
    restored();
    const logPath = join(stateDir, "tui.log");
    assert.equal((await stat(logPath)).mode & 0o777, 0o600);
    assert.doesNotMatch(output() + await readFile(logPath, "utf8"), /#[A-Za-z0-9_-]{43}/);
  });

  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    it(`restores the terminal and stops the server on ${signal}`, async () => {
      await ready();
      process.kill(await pidOf("tui/main.js"), signal);
      await gone();
      restored();
    });
  }

  it("leaves no server when it is killed outright", async () => {
    await ready();
    process.kill(await pidOf("tui/main.js"), "SIGKILL");
    await gone();
  });

  it("ends with a sentence when its server dies", async () => {
    await ready();
    process.kill(await pidOf("server/main.js"), "SIGKILL");
    await gone();
    restored();
    assert.match(output(), /The Schaltpult server stopped unexpectedly\./);
  });

  it("joins a server that already runs, without a login, and leaves it running", async () => {
    // The first client's own server is the running one here.
    await ready();
    const serverPid = await pidOf("server/main.js");
    const joined = spawnTui();
    try {
      await joined.waitFor(text => text.includes("Choose a project"), () => `the second project list; got ${JSON.stringify(joined.output().slice(-600))}`);
      assert.match(joined.output(), /Using the server that already runs/);
      assert.doesNotMatch(joined.output(), /Login link/);
      joined.write("\x03");
      await joined.waitFor(text => text.includes("Press Ctrl+C again"), () => "the question");
      joined.write("\x03");
      await until(() => joined.child.exitCode !== null, "the second client to end");
      assert.equal(joined.child.exitCode, 0);
      assert.equal([...(await processesOf(stateDir)).values()].filter(command => command.includes("server/main.js")).length, 1);
      assert.equal(await pidOf("server/main.js"), serverPid);
    } finally {
      joined.child.kill("SIGKILL");
    }
  });

  const startAgain = (args: string): void => {
    pty.clearOutput();
    pty = spawnTui(args);
  };
  /** Choose a menu entry by its words, in the project `args` names. */
  async function chooseInMenu(words: string): Promise<void> {
    await waitText(text => text.includes("Connected"), () => `the chat screen; got ${JSON.stringify(output().slice(-600))}`);
    pty.write("\x1b[15~");
    await waitText(text => text.includes("Letters: filter"), () => "the menu");
    pty.clearOutput();
    pty.write(words);
    await waitText(text => text.includes(`Filter: ${words}`), () => `the entry; got ${JSON.stringify(output().slice(-600))}`);
    pty.write("\r");
  }

  it("quits and keeps its server, which the next client joins and stops", async () => {
    pty.child.kill("SIGKILL");
    await gone();
    startAgain(`--project "${stateDir}" --host 0.0.0.0`);
    await chooseInMenu("keep the server");
    await until(() => pty.child.exitCode !== null, "the client to end");
    restored();
    assert.match(output(), /keeps running at http:\/\/127\.0\.0\.1:\d+/);
    const serverPid = await pidOf("server/main.js");
    await observationWindow(500, "the closed channel must not stop the server");
    assert.equal(await pidOf("server/main.js"), serverPid);
    startAgain(`--project "${stateDir}"`);
    await chooseInMenu("stop the server");
    await waitText(text => text.includes("Stop the server?"), () => "the question");
    await pastGuard();
    pty.write("\x1b[B");
    pty.write("\r");
    await gone();
    restored();
    assert.equal(pty.child.exitCode, 0);
  });

  it("two clients that start together use one server", async () => {
    const other = spawnTui();
    try {
      await ready();
      await other.waitFor(text => text.includes("Choose a project"), () => `the other project list; got ${JSON.stringify(other.output().slice(-600))}`);
      assert.equal([...(await processesOf(stateDir)).values()].filter(command => command.includes("server/main.js")).length, 1);
    } finally {
      other.child.kill("SIGKILL");
    }
  });

  it("Ctrl+C in the external editor ends only the editor", async () => {
    pty.child.kill("SIGKILL");
    await gone();
    const project = await mkdtemp(join(tmpdir(), "schaltpult-tui-project-"));
    try {
      await writeFile(join(project, "notes.txt"), "some notes");
      pty = spawnTui(`--project "${project}"`, { VISUAL: "echo editor-is-open; sleep 30; :" });
      await waitText(text => text.includes("Connected"), () => `the chat screen; got ${JSON.stringify(output().slice(-600))}`);
      const serverPid = await pidOf("server/main.js");
      pty.write("\x1b[15~");
      await waitText(text => text.includes("Letters: filter"), () => "the menu");
      pty.write("Files");
      await waitText(text => text.includes("Filter: Files"), () => `the entry; got ${JSON.stringify(output().slice(-600))}`);
      // The filter lists the file too: only the page's own row takes the Enter.
      pty.clearOutput();
      pty.write("\r");
      await waitText(text => /\x1b\[7m[^\x1b]*notes\.txt/.test(text), () => `the files page; got ${JSON.stringify(output().slice(-600))}`);
      pty.write("\r");
      await waitText(text => text.includes("e: open in the editor"), () => `the file; got ${JSON.stringify(output().slice(-600))}`);
      pty.write("e");
      await waitText(text => text.includes("editor-is-open"), () => "the editor");
      pty.clearOutput();
      pty.write("\x03");
      await waitText(text => text.includes("Connected"), () => `the client to return; got ${JSON.stringify(output().slice(-600))}`);
      await observationWindow(500, "the editor exit must not stop the server");
      assert.equal(await pidOf("server/main.js"), serverPid);
      pty.write("\x03");
      await waitText(text => text.includes("Press Ctrl+C again"), () => "the question");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  /** Reset through the menu; needs an open project. */
  async function reset(): Promise<void> {
    await writeFile(configPath(), "{}");
    pty.write("\r");
    await waitText(text => text.includes("Connected"), () => `the chat screen; got ${JSON.stringify(output().slice(-600))}`);
    pty.write("\x1b[15~");
    await waitText(text => text.includes("Letters: filter"), () => "the menu");
    pty.clearOutput();
    pty.write("Reset settings and state");
    await waitText(text => text.includes("Filter: Reset settings and state"), () => `the entry; got ${JSON.stringify(output().slice(-600))}`);
    pty.write("\r");
    await waitText(text => text.includes("To confirm, type"), () => "the question");
    pty.write(RESET_PHRASE);
    await pastGuard();
    pty.clearOutput();
    for (const key of ["\x1b[B", "\x1b[B", "\r"]) pty.write(key);
    await until(() => !existsSync(configPath()), "the agents file of this test to be deleted");
  }

  it("resets its own server and continues with a fresh one", async () => {
    await ready();
    const before = await pidOf("server/main.js");
    await reset();
    await waitText(text => /Choose a project|Connected/.test(text), () => `the start after the reset; got ${JSON.stringify(output().slice(-800))}`);
    assert.notEqual(await pidOf("server/main.js"), before);
    // It is a client with a working server again, and ends as usual.
    pty.write("\x03");
    await waitText(text => text.includes("Press Ctrl+C again"), () => "the question");
    pty.write("\x03");
    await gone();
    restored();
  });

  it("joins again after it reset a server that it did not start", async () => {
    pty.child.kill("SIGKILL");
    await gone();
    await rm(stateDir, { recursive: true, force: true, maxRetries: 5 });
    stateDir = await freshStateDir();
    const env = ptyTuiEnv({ stateDir, config: configPath() });
    const server = spawn(process.execPath, [join(process.cwd(), "dist-test/src/server/main.js"), "--port", "0"], { env, stdio: ["ignore", "pipe", "pipe"] });
    try {
      let line = "";
      server.stdout.on("data", (chunk: Buffer) => { line += chunk.toString("utf8"); });
      server.stderr.resume();
      await until(() => line.includes("#"), "the server");
      pty.clearOutput();
      pty = spawnTui();
      await ready();
      await reset();
      await waitText(text => /Choose a project|Connected/.test(text), () => `the start after the reset; got ${JSON.stringify(output().slice(-800))}`);
      assert.match(output(), /Using the server that already runs/);
      assert.equal(server.exitCode, null, "the server it did not start still runs");
    } finally {
      server.kill("SIGTERM");
    }
  });

  it("--set-auth asks on this terminal, hides the password and writes the file", async () => {
    pty.child.kill("SIGKILL");
    await gone();
    const authPath = join(stateDir, "auth", "auth.json");
    pty = spawnTui(`--set-auth --auth-file "${authPath}"`);
    const exited = new Promise<number | null>(resolve => { pty.child.once("exit", resolve); });
    await waitText(text => text.includes("Username: "), () => "the username prompt");
    pty.write("me\r");
    await waitText(text => text.includes("Password: "), () => "the password prompt");
    pty.write("correct horse battery\r");
    await waitText(text => text.includes("Confirm password: "), () => "the confirmation prompt");
    pty.write("correct horse battery\r");
    assert.equal(await exited, 0);
    assert.doesNotMatch(output(), /correct horse/);
    assert.equal((JSON.parse(await readFile(authPath, "utf8")) as { username: string }).username, "me");
    assert.equal((await stat(authPath)).mode & 0o777, 0o600);
  });
});
