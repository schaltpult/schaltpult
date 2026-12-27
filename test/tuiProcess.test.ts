// The real process on a real pseudo-terminal: it starts its own server, and
// every way out leaves a usable terminal and no server behind.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RESET_PHRASE } from "../src/wire/resetPhrase.js";

const MAIN = join(process.cwd(), "dist-test/src/tui/main.js");
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function until(ready: () => boolean | Promise<boolean>, what: () => string, timeoutMs = 25_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!await ready()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what()}`);
    await pause(25);
  }
}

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
  let child: ChildProcess;
  let output: string;
  /** Never the developer's own: the tests below reset the app. */
  const configPath = (): string => join(stateDir, "agents.json");

  beforeEach(async () => {
    stateDir = await mkdtemp(join(tmpdir(), "schaltpult-tui-"));
    output = "";
    // `script` (util-linux) gives the process a pseudo-terminal.
    child = spawn("script", ["-qfec", `stty rows 24 cols 100; exec "${process.execPath}" "${MAIN}"`, "/dev/null"], {
      env: { ...process.env, SCHALTPULT_STATE_DIR: stateDir, SCHALTPULT_CONFIG: configPath(), TERM: "xterm-256color", SHELL: "/bin/sh" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
  });
  afterEach(async () => {
    child.kill("SIGKILL");
    for (const pid of (await processesOf(stateDir)).keys()) {
      try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    }
    await rm(stateDir, { recursive: true, force: true, maxRetries: 5 });
  });

  const pidOf = async (part: string): Promise<number> => {
    for (const [pid, command] of await processesOf(stateDir)) if (command.startsWith(process.execPath) && command.includes(part)) return pid;
    throw new Error(`no process ${part}`);
  };
  const ready = (): Promise<void> => until(() => output.includes("Choose a project"), () => `the project list; got ${JSON.stringify(output.slice(-600))}`);
  const gone = (): Promise<void> => {
    let left = "";
    return until(async () => { const all = await processesOf(stateDir); left = [...all.values()].join("; "); return all.size === 0; }, () => `the processes to end; left: ${left}`);
  };
  const restored = (): void => {
    const last = (on: string, off: string): void => assert.ok(output.lastIndexOf(off) > output.lastIndexOf(on), `${JSON.stringify(off)} must follow ${JSON.stringify(on)}`);
    last("\x1b[?1049h", "\x1b[?1049l");
    last("\x1b[?25l", "\x1b[?25h");
    last("\x1b[?1006h", "\x1b[?1006l");
    last("\x1b[?2004h", "\x1b[?2004l");
  };

  it("quits on Ctrl+C twice, and the login link appears nowhere", async () => {
    await ready();
    child.stdin!.write("\x03");
    await until(() => output.includes("Press Ctrl+C again"), () => "the question");
    child.stdin!.write("\x03");
    await gone();
    restored();
    const logPath = join(stateDir, "tui.log");
    assert.equal((await stat(logPath)).mode & 0o777, 0o600);
    assert.doesNotMatch(output + await readFile(logPath, "utf8"), /#[A-Za-z0-9_-]{43}/);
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
    assert.match(output, /The Schaltpult server stopped unexpectedly\./);
  });

  it("joins a server that already runs, without a login, and leaves it running", async () => {
    // The first client's own server is the running one here.
    await ready();
    const serverPid = await pidOf("server/main.js");
    let joinedOutput = "";
    const joined = spawn("script", ["-qfec", `stty rows 24 cols 100; exec "${process.execPath}" "${MAIN}"`, "/dev/null"], {
      env: { ...process.env, SCHALTPULT_STATE_DIR: stateDir, SCHALTPULT_CONFIG: configPath(), TERM: "xterm-256color", SHELL: "/bin/sh" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      joined.stdout.on("data", (chunk: Buffer) => { joinedOutput += chunk.toString("utf8"); });
      await until(() => joinedOutput.includes("Choose a project"), () => `the second project list; got ${JSON.stringify(joinedOutput.slice(-600))}`);
      assert.match(joinedOutput, /Using the server that already runs/);
      assert.doesNotMatch(joinedOutput, /Login link/);
      joined.stdin.write("\x03");
      await until(() => joinedOutput.includes("Press Ctrl+C again"), () => "the question");
      joined.stdin.write("\x03");
      await until(() => joined.exitCode !== null, () => "the second client to end");
      assert.equal(joined.exitCode, 0);
      assert.equal([...(await processesOf(stateDir)).values()].filter(command => command.includes("server/main.js")).length, 1);
      assert.equal(await pidOf("server/main.js"), serverPid);
    } finally {
      joined.kill("SIGKILL");
    }
  });

  const startAgain = (args: string): void => {
    output = "";
    child = spawn("script", ["-qfec", `stty rows 24 cols 100; exec "${process.execPath}" "${MAIN}" ${args}`, "/dev/null"], {
      env: { ...process.env, SCHALTPULT_STATE_DIR: stateDir, SCHALTPULT_CONFIG: configPath(), TERM: "xterm-256color", SHELL: "/bin/sh" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
  };
  /** Choose a menu entry by its words, in the project `args` names. */
  async function chooseInMenu(words: string): Promise<void> {
    await until(() => output.includes("Connected"), () => `the chat screen; got ${JSON.stringify(output.slice(-600))}`);
    child.stdin!.write("\x1b[15~");
    await until(() => output.includes("Letters: filter"), () => "the menu");
    output = "";
    child.stdin!.write(words);
    await until(() => output.includes(`Filter: ${words}`), () => `the entry; got ${JSON.stringify(output.slice(-600))}`);
    child.stdin!.write("\r");
  }

  it("quits and keeps its server, which the next client joins and stops", async () => {
    child.kill("SIGKILL");
    await gone();
    startAgain(`--project "${stateDir}" --host 0.0.0.0`);
    await chooseInMenu("keep the server");
    await until(() => child.exitCode !== null, () => "the client to end");
    restored();
    assert.match(output, /keeps running at http:\/\/127\.0\.0\.1:\d+/);
    const serverPid = await pidOf("server/main.js");
    await pause(500); // the closed channel must not stop it
    assert.equal(await pidOf("server/main.js"), serverPid);
    startAgain(`--project "${stateDir}"`);
    await chooseInMenu("stop the server");
    await until(() => output.includes("Stop the server?"), () => "the question");
    await pause(500); // the question ignores an early Enter
    child.stdin!.write("\x1b[B");
    child.stdin!.write("\r");
    await gone();
    restored();
    assert.equal(child.exitCode, 0);
  });

  it("two clients that start together use one server", async () => {
    let otherOutput = "";
    const other = spawn("script", ["-qfec", `stty rows 24 cols 100; exec "${process.execPath}" "${MAIN}"`, "/dev/null"], {
      env: { ...process.env, SCHALTPULT_STATE_DIR: stateDir, SCHALTPULT_CONFIG: configPath(), TERM: "xterm-256color", SHELL: "/bin/sh" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      other.stdout.on("data", (chunk: Buffer) => { otherOutput += chunk.toString("utf8"); });
      await ready();
      await until(() => otherOutput.includes("Choose a project"), () => `the other project list; got ${JSON.stringify(otherOutput.slice(-600))}`);
      assert.equal([...(await processesOf(stateDir)).values()].filter(command => command.includes("server/main.js")).length, 1);
    } finally {
      other.kill("SIGKILL");
    }
  });

  it("Ctrl+C in the external editor ends only the editor", async () => {
    child.kill("SIGKILL");
    await gone();
    const project = await mkdtemp(join(tmpdir(), "schaltpult-tui-project-"));
    try {
      await writeFile(join(project, "notes.txt"), "some notes");
      output = "";
      child = spawn("script", ["-qfec", `stty rows 24 cols 100; exec "${process.execPath}" "${MAIN}" --project "${project}"`, "/dev/null"], {
        env: { ...process.env, SCHALTPULT_STATE_DIR: stateDir, SCHALTPULT_CONFIG: configPath(), TERM: "xterm-256color", SHELL: "/bin/sh", VISUAL: "echo editor-is-open; sleep 30; :" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      child.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
      await until(() => output.includes("Connected"), () => `the chat screen; got ${JSON.stringify(output.slice(-600))}`);
      const serverPid = await pidOf("server/main.js");
      child.stdin!.write("\x1b[15~");
      await until(() => output.includes("Letters: filter"), () => "the menu");
      child.stdin!.write("Project files");
      await until(() => output.includes("Filter: Project files"), () => `the entry; got ${JSON.stringify(output.slice(-600))}`);
      // The filter lists the file too: only the page's own row takes the Enter.
      output = "";
      child.stdin!.write("\r");
      await until(() => /\x1b\[7m[^\x1b]*notes\.txt/.test(output), () => `the files page; got ${JSON.stringify(output.slice(-600))}`);
      child.stdin!.write("\r");
      await until(() => output.includes("e: open in the editor"), () => `the file; got ${JSON.stringify(output.slice(-600))}`);
      child.stdin!.write("e");
      await until(() => output.includes("editor-is-open"), () => "the editor");
      output = "";
      child.stdin!.write("\x03");
      await until(() => output.includes("Connected"), () => `the client to return; got ${JSON.stringify(output.slice(-600))}`);
      await pause(500);
      assert.equal(await pidOf("server/main.js"), serverPid);
      child.stdin!.write("\x03");
      await until(() => output.includes("Press Ctrl+C again"), () => "the question");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  /** Reset through the menu; needs an open project. */
  async function reset(): Promise<void> {
    await writeFile(configPath(), "{}");
    child.stdin!.write("\r");
    await until(() => output.includes("Connected"), () => `the chat screen; got ${JSON.stringify(output.slice(-600))}`);
    child.stdin!.write("\x1b[15~");
    await until(() => output.includes("Letters: filter"), () => "the menu");
    output = "";
    child.stdin!.write("Reset settings and state");
    await until(() => output.includes("Filter: Reset settings and state"), () => `the entry; got ${JSON.stringify(output.slice(-600))}`);
    child.stdin!.write("\r");
    await until(() => output.includes("To confirm, type"), () => "the question");
    child.stdin!.write(RESET_PHRASE);
    await pause(500); // the question ignores an early Enter
    output = "";
    for (const key of ["\x1b[B", "\x1b[B", "\r"]) child.stdin!.write(key);
    await until(() => !existsSync(configPath()), () => "the agents file of this test to be deleted");
  }

  it("resets its own server and continues with a fresh one", async () => {
    await ready();
    const before = await pidOf("server/main.js");
    await reset();
    await until(() => /Choose a project|Connected/.test(output), () => `the start after the reset; got ${JSON.stringify(output.slice(-800))}`);
    assert.notEqual(await pidOf("server/main.js"), before);
    // It is a client with a working server again, and ends as usual.
    child.stdin!.write("\x03");
    await until(() => output.includes("Press Ctrl+C again"), () => "the question");
    child.stdin!.write("\x03");
    await gone();
    restored();
  });

  it("joins again after it reset a server that it did not start", async () => {
    child.kill("SIGKILL");
    await gone();
    await rm(stateDir, { recursive: true, force: true, maxRetries: 5 });
    stateDir = await mkdtemp(join(tmpdir(), "schaltpult-tui-"));
    const env = { ...process.env, SCHALTPULT_STATE_DIR: stateDir, SCHALTPULT_CONFIG: configPath(), TERM: "xterm-256color", SHELL: "/bin/sh" };
    const server = spawn(process.execPath, [join(process.cwd(), "dist-test/src/server/main.js"), "--port", "0"], { env, stdio: ["ignore", "pipe", "pipe"] });
    try {
      let line = "";
      server.stdout.on("data", (chunk: Buffer) => { line += chunk.toString("utf8"); });
      server.stderr.resume();
      await until(() => line.includes("#"), () => "the server");
      output = "";
      child = spawn("script", ["-qfec", `stty rows 24 cols 100; exec "${process.execPath}" "${MAIN}"`, "/dev/null"], { env, stdio: ["pipe", "pipe", "pipe"] });
      child.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
      await ready();
      await reset();
      await until(() => /Choose a project|Connected/.test(output), () => `the start after the reset; got ${JSON.stringify(output.slice(-800))}`);
      assert.match(output, /Using the server that already runs/);
      assert.equal(server.exitCode, null, "the server it did not start still runs");
    } finally {
      server.kill("SIGTERM");
    }
  });
});
