import { strict as assert } from "node:assert";
import { readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { runSetWebappAuth, type SetWebappAuthOptions } from "../src/server/setWebappAuth.js";
import { readAuthFile, readOptionalAuthFile, verifyPassword } from "../src/server/authFile.js";
import { untilTime } from "./support/ticks.js";
import { withTempDir } from "./support/tempDir.js";

const PASSWORD = "CorrectHorseBatteryStaple";

type Step = { prompt: string; answer: string } | { prompt: string; eof: true };
type SetupOutcome = { ok: true; result: boolean } | { ok: false; error: unknown };

/** Drives runSetWebappAuth over non-TTY pipes, answering each prompt as it appears. */
async function runScripted(
  options: Omit<SetWebappAuthOptions, "input" | "output">,
  steps: Step[],
): Promise<{ outcome: SetupOutcome; output: string }> {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = "";
  let cursor = 0;
  let settled = false;
  let waiters: Array<() => void> = [];
  const notify = (): void => { const pending = waiters; waiters = []; for (const wake of pending) wake(); };
  output.on("data", (chunk: Buffer) => { text += chunk.toString("utf8"); notify(); });

  const task = runSetWebappAuth({ ...options, input, output });
  const outcome: Promise<SetupOutcome> = task.then(
    result => ({ ok: true as const, result }),
    error => ({ ok: false as const, error }),
  );
  void outcome.then(() => { settled = true; notify(); });

  async function waitFor(prompt: string): Promise<void> {
    for (;;) {
      const index = text.indexOf(prompt, cursor);
      if (index >= 0) { cursor = index + prompt.length; return; }
      if (settled) throw new Error(`setup finished before expected prompt ${JSON.stringify(prompt)}; output: ${JSON.stringify(text)}`);
      await new Promise<void>(resolve => waiters.push(resolve));
    }
  }

  try {
    for (const step of steps) {
      await waitFor(step.prompt);
      if ("eof" in step) input.end();
      else input.write(`${step.answer}\n`);
    }
    const resolved = await outcome;
    // Let any final PassThrough data events flush before reading `text`.
    await new Promise<void>(resolve => setImmediate(resolve));
    return { outcome: resolved, output: text };
  } finally {
    input.destroy();
    output.destroy();
  }
}

const withTempRoot = <T>(run: (root: string) => Promise<T>): Promise<T> =>
  withTempDir("acp-set-auth-", run);

const happySteps = (username = "alice", password = PASSWORD): Step[] => [
  { prompt: "Username: ", answer: username },
  { prompt: "Password: ", answer: password },
  { prompt: "Confirm password: ", answer: password },
];

describe("set-webapp-auth setup command", () => {
  it("writes a valid version 1 credential in a new 0700 directory and never echoes the password or hash", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "config", "auth.json");
      const { outcome, output } = await runScripted({ path }, happySteps());
      assert.deepEqual(outcome, { ok: true, result: true });

      const rawText = await readFile(path, "utf8");
      const raw = JSON.parse(rawText) as Record<string, unknown>;
      assert.equal(raw.version, 1);
      assert.equal(raw.username, "alice");
      assert.equal(typeof raw.passwordHash, "string");
      assert.match(raw.passwordHash as string, /^scrypt\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
      assert.equal("allowedHosts" in raw, false);

      const credential = await readAuthFile(path);
      assert.deepEqual(credential, { username: "alice", passwordHash: raw.passwordHash });
      assert.equal(await verifyPassword(PASSWORD, credential.passwordHash), true);

      assert.ok(output.includes(path), "prints the written path");
      assert.ok(output.includes("next server start"), "notes the next server start");
      assert.equal(output.includes(PASSWORD), false, "password never echoed");
      assert.equal(output.includes(raw.passwordHash as string), false, "hash never echoed");
      assert.equal(rawText.includes(PASSWORD), false, "plaintext password never written");
      if (process.platform !== "win32") {
        assert.equal((await stat(path)).mode & 0o777, 0o600);
        assert.equal((await stat(dirname(path))).mode & 0o777, 0o700);
      }
    });
  });

  it("rejects an empty username and re-prompts", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      const { outcome, output } = await runScripted({ path }, [
        { prompt: "Username: ", answer: "" },
        ...happySteps("bob"),
      ]);
      assert.equal(outcome.ok && outcome.result, true);
      assert.ok(output.includes("Username must not be empty."));
      assert.equal((await readAuthFile(path)).username, "bob");
    });
  });

  it("rejects a 300-character username with a clear error, re-prompts, and stores the trimmed NFC username", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      const { outcome, output } = await runScripted({ path }, [
        { prompt: "Username: ", answer: "a".repeat(300) },
        { prompt: "Username: ", answer: "  Cafe\u0301  " },
        { prompt: "Password: ", answer: PASSWORD },
        { prompt: "Confirm password: ", answer: PASSWORD },
      ]);
      assert.deepEqual(outcome, { ok: true, result: true });
      assert.ok(output.includes("Username must be at most 256 characters."));
      assert.equal((await readAuthFile(path)).username, "Caf\u00e9");
    });
  });

  it("rejects a short password and a mismatched confirmation, then accepts the second pair", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      const { outcome, output } = await runScripted({ path }, [
        { prompt: "Username: ", answer: "alice" },
        { prompt: "Password: ", answer: "short" },
        { prompt: "Password: ", answer: PASSWORD },
        { prompt: "Confirm password: ", answer: `${PASSWORD}-mismatch` },
        { prompt: "Password: ", answer: PASSWORD },
        { prompt: "Confirm password: ", answer: PASSWORD },
      ]);
      assert.equal(outcome.ok && outcome.result, true);
      assert.ok(output.includes("at least 16 characters"));
      assert.ok(output.includes("do not match"));
      const credential = await readAuthFile(path);
      assert.equal(await verifyPassword(PASSWORD, credential.passwordHash), true);
    });
  });

  it("generates a 22-char base64url password on an empty Password answer, prints it once, and skips confirm", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      const { outcome, output } = await runScripted({ path }, [
        { prompt: "Username: ", answer: "alice" },
        { prompt: "Password: ", answer: "" },
      ]);
      assert.equal(outcome.ok && outcome.result, true);
      assert.equal(output.split("Generated password:").length - 1, 1, "printed once");
      const match = /Generated password: ([A-Za-z0-9_-]{22})/.exec(output);
      assert.ok(match !== null, "generated password line present");
      const generated = match[1]!;
      assert.match(generated, /^[A-Za-z0-9_-]{22}$/);
      assert.equal(output.split(generated).length - 1, 1, "password value appears once");
      assert.equal(output.includes("Confirm password"), false, "confirm skipped");
      const credential = await readAuthFile(path);
      assert.equal(await verifyPassword(generated, credential.passwordHash), true);
      assert.equal((await readFile(path, "utf8")).includes(generated), false, "generated value never stored in plaintext");
    });
  });

  it("declines to overwrite an existing file on an empty or n answer, leaving it byte-identical", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      const original = '{"version":1,"username":"original","passwordHash":"scrypt$' + "A".repeat(22) + "$" + "B".repeat(43) + '"}\n';
      await writeFile(path, original, { mode: 0o600 });
      for (const answer of ["", "n"]) {
        const { outcome, output } = await runScripted({ path }, [{ prompt: "Overwrite? [y/N] ", answer }]);
        assert.deepEqual(outcome, { ok: true, result: false }, `answer ${JSON.stringify(answer)}`);
        assert.equal(output.includes("Overwrite?"), true);
        assert.equal(await readFile(path, "utf8"), original);
      }
    });
  });

  it("overwrites an existing file when the overwrite prompt is answered y", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      await writeFile(path, "original", { mode: 0o600 });
      const { outcome } = await runScripted({ path }, [
        { prompt: "Overwrite? [y/N] ", answer: "y" },
        ...happySteps("overwritten", PASSWORD),
      ]);
      assert.deepEqual(outcome, { ok: true, result: true });
      const credential = await readAuthFile(path);
      assert.equal(credential.username, "overwritten");
    });
  });

  it("--force skips the overwrite prompt on an existing file", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      await writeFile(path, "original", { mode: 0o600 });
      const { outcome, output } = await runScripted({ path, force: true }, happySteps("forced", PASSWORD));
      assert.deepEqual(outcome, { ok: true, result: true });
      assert.equal(output.includes("Overwrite?"), false);
      assert.equal((await readAuthFile(path)).username, "forced");
    });
  });

  it("writes allowedHosts entries in canonical form (lowercase DNS, compressed IPv6)", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      const { outcome } = await runScripted({ path, allowedHosts: ["MyBox.lan:8080", "[FE80:0::1]:8080"] }, happySteps());
      assert.deepEqual(outcome, { ok: true, result: true });
      const credential = await readAuthFile(path);
      assert.deepEqual(credential.allowedHosts, ["mybox.lan:8080", "[fe80::1]:8080"]);
      const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      assert.deepEqual(raw.allowedHosts, ["mybox.lan:8080", "[fe80::1]:8080"]);
    });
  });

  it("renders the username and overwrite prompts through readline so TTY backspace redraws the label, not '> ', and never echoes the password", async function () {
    this.timeout(30_000);
    function fakeTty(): PassThrough & { isTTY: boolean; setRawMode(mode: boolean): void } {
      const input = new PassThrough() as PassThrough & { isTTY: boolean; setRawMode(mode: boolean): void };
      input.isTTY = true;
      input.setRawMode = () => {};
      return input;
    }

    await withTempRoot(async root => {
      const path = join(root, "new-auth.json");
      const input = fakeTty();
      const output = new PassThrough();
      let text = "";
      output.on("data", (chunk: Buffer) => { text += chunk.toString("utf8"); });
      const task = runSetWebappAuth({ path, input, output });
      await untilTime(() => text.includes("Username: "), 5_000, "username prompt");
      const before = text.length;
      input.write("x\u007f");
      await untilTime(() => text.slice(before).includes("Username: "), 5_000, "username backspace refresh");
      assert.equal(text.includes("> "), false, "readline's default prompt is never rendered");
      input.write("alice\n");
      await untilTime(() => text.includes("Password: "), 5_000, "password prompt");
      input.write(`${PASSWORD}\n`);
      await untilTime(() => text.includes("Confirm password: "), 5_000, "confirm prompt");
      input.write(`${PASSWORD}\n`);
      assert.equal(await task, true);
      assert.equal(text.includes(PASSWORD), false, "the password is never echoed");
      assert.equal(text.includes("> "), false);
      assert.equal((await readAuthFile(path)).username, "alice");
    });

    await withTempRoot(async root => {
      const path = join(root, "existing-auth.json");
      await writeFile(path, "original", { mode: 0o600 });
      const input = fakeTty();
      const output = new PassThrough();
      let text = "";
      output.on("data", (chunk: Buffer) => { text += chunk.toString("utf8"); });
      const task = runSetWebappAuth({ path, input, output });
      await untilTime(() => text.includes("Overwrite? [y/N] "), 5_000, "overwrite prompt");
      const before = text.length;
      input.write("x\u007f");
      await untilTime(() => text.slice(before).includes("Overwrite? [y/N] "), 5_000, "overwrite backspace refresh");
      assert.equal(text.includes("> "), false, "readline's default prompt is never rendered");
      input.write("n\n");
      assert.equal(await task, false);
      assert.equal(await readFile(path, "utf8"), "original");
    });
  });

  it("writes the public origin, and refuses a wrong one before prompting without repeating it", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      const refused = await runScripted({ path, publicOrigins: ["https://chat.example", "http://secret.example"] }, []);
      assert.equal(refused.outcome.ok, false);
      assert.equal(refused.output, "");
      assert.doesNotMatch(String((refused.outcome as { error: unknown }).error), /secret/);
      const { outcome } = await runScripted({ path, publicOrigins: ["https://Chat.example/"] }, happySteps());
      assert.deepEqual(outcome, { ok: true, result: true });
      assert.equal(JSON.parse(await readFile(path, "utf8")).publicOrigin, "https://chat.example", "one address stays a string");
      await runScripted({ path, force: true, publicOrigins: ["https://chat.example", "https://10.0.0.5:8443"] }, happySteps());
      assert.deepEqual((await readAuthFile(path)).publicOrigins, ["https://chat.example", "https://10.0.0.5:8443"]);
    });
  });

  it("rejects malformed allowedHosts before prompting or writing", async function () {
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      const { outcome, output } = await runScripted({ path, allowedHosts: ["not-a-host"] }, []);
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.match(String(outcome.error), /not a valid host:port/);
      assert.equal(output.includes("Username:"), false);
      assert.equal(await readOptionalAuthFile(path), undefined);
    });
  });

  it("verifies NFC and NFD spellings of the same password through the written credential", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      const nfc = `Caf\u00e9${"x".repeat(12)}`;
      const nfd = `Cafe\u0301${"x".repeat(12)}`;
      const { outcome } = await runScripted({ path }, happySteps("alice", nfd));
      assert.deepEqual(outcome, { ok: true, result: true });
      const credential = await readAuthFile(path);
      assert.equal(await verifyPassword(nfd, credential.passwordHash), true);
      assert.equal(await verifyPassword(nfc, credential.passwordHash), true);
    });
  });

  it("rejects cleanly when the input closes at a prompt (no hang)", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "auth.json");
      const atUsername = await runScripted({ path }, [{ prompt: "Username: ", eof: true }]);
      assert.equal(atUsername.outcome.ok, false);
      if (!atUsername.outcome.ok) assert.match(String(atUsername.outcome.error), /input closed before an answer was given/);
      await assert.rejects(stat(path), (error: NodeJS.ErrnoException) => error.code === "ENOENT");

      const atPassword = await runScripted({ path }, [
        { prompt: "Username: ", answer: "alice" },
        { prompt: "Password: ", eof: true },
      ]);
      assert.equal(atPassword.outcome.ok, false);
      if (!atPassword.outcome.ok) assert.match(String(atPassword.outcome.error), /input closed before an answer was given/);
      await assert.rejects(stat(path), (error: NodeJS.ErrnoException) => error.code === "ENOENT");
    });
  });

  it("accepts a fully piped script whose answers all arrive before the prompts", async function () {
    this.timeout(30_000);
    await withTempRoot(async root => {
      const path = join(root, "config", "auth.json");
      const input = new PassThrough();
      const output = new PassThrough();
      let text = "";
      output.on("data", (chunk: Buffer) => { text += chunk.toString("utf8"); });
      input.end(`alice\n${PASSWORD}\n${PASSWORD}\n`);
      const result = await runSetWebappAuth({ path, input, output });
      assert.equal(result, true);
      const credential = await readAuthFile(path);
      assert.equal(credential.username, "alice");
      assert.equal(await verifyPassword(PASSWORD, credential.passwordHash), true);
      assert.match(text, /Username: /);
      assert.equal(text.includes(PASSWORD), false, "the password is never echoed");
    });
  });
});
