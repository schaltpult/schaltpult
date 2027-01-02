// Interactive setup for the webapp login credential (`--set-auth`).
// Prompts for username and password, enforces >= 16 chars or generates a
// 128-bit value, and writes the version-1 auth file atomically.

import { randomBytes } from "node:crypto";
import { stat as statPath } from "node:fs/promises";
import { createInterface, type Interface } from "node:readline";
import { Writable } from "node:stream";
import {
  hashPassword,
  normalizeUsername,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  validateAllowedHosts,
  validatePublicOrigins,
  writeAuthFile,
  type AuthCredential,
} from "./authFile.js";

export type SetWebappAuthOptions = {
  path: string;
  allowedHosts?: readonly string[];
  publicOrigins?: readonly string[];
  force?: boolean;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
};

export async function runSetWebappAuth(options: SetWebappAuthOptions): Promise<boolean> {
  const { path } = options;
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const validatedHosts = options.allowedHosts !== undefined && options.allowedHosts.length > 0
    ? validateAllowedHosts(options.allowedHosts)
    : undefined;
  const publicOrigins = options.publicOrigins !== undefined && options.publicOrigins.length > 0
    ? validatePublicOrigins(options.publicOrigins)
    : undefined;

  let muted = false;
  // Readline echoes typed characters through its output stream; filter them
  // while muted so password input never reaches the terminal.
  const filter = new Writable({
    write(chunk, _encoding, callback) {
      if (!muted) output.write(chunk as Buffer);
      callback();
    },
  });
  const terminal = (input as NodeJS.ReadStream).isTTY === true;
  const rl: Interface = createInterface({ input, output: filter, terminal });
  // Queue lines instead of using rl.question: with piped stdin all lines can
  // arrive before the next prompt is asked, and readline drops unanswered lines.
  const queued: string[] = [];
  const waiters: Array<{ resolve(answer: string): void; reject(error: Error): void }> = [];
  let closed = false;
  rl.on("line", (line) => {
    const waiter = waiters.shift();
    if (waiter !== undefined) waiter.resolve(line);
    else queued.push(line);
  });
  rl.on("close", () => {
    closed = true;
    for (const waiter of waiters.splice(0)) waiter.reject(new Error("input closed before an answer was given"));
  });
  function nextAnswer(): Promise<string> {
    if (queued.length > 0) return Promise.resolve(queued.shift()!);
    if (closed) return Promise.reject(new Error("input closed before an answer was given"));
    return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
  }

  async function ask(prompt: string, secret = false): Promise<string> {
    if (closed) {
      // All piped lines already arrived and readline closed; the queued
      // answers still get their prompt text without touching the interface.
      output.write(prompt);
    } else {
      rl.setPrompt(prompt);
      rl.prompt();
    }
    muted = secret;
    try {
      const answer = await nextAnswer();
      if (secret || !terminal) output.write("\n");
      return answer;
    } finally {
      muted = false;
    }
  }

  try {
    if (!options.force) {
      let exists = true;
      try {
        await statPath(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") exists = false;
        else throw error;
      }
      if (exists) {
        const answer = await ask(`Auth file already exists: ${path}\nOverwrite? [y/N] `);
        const normalized = answer.trim().toLowerCase();
        if (normalized !== "y" && normalized !== "yes") {
          output.write(`Not overwritten: ${path}\n`);
          return false;
        }
      }
    }

    let username = "";
    for (;;) {
      const answer = normalizeUsername(await ask("Username: "));
      if (answer.length > 0) {
        if (answer.length > USERNAME_MAX_LENGTH) {
          output.write(`Username must be at most ${USERNAME_MAX_LENGTH} characters.\n`);
          continue;
        }
        username = answer;
        break;
      }
      output.write("Username must not be empty.\n");
    }

    let password = "";
    for (;;) {
      const first = await ask("Password: ", true);
      if (first.length === 0) {
        password = randomBytes(16).toString("base64url");
        output.write(`Generated password: ${password}\n`);
        break;
      }
      const normalized = first.normalize("NFC");
      if (normalized.length < PASSWORD_MIN_LENGTH) {
        output.write("Password must be at least 16 characters.\n");
        continue;
      }
      if (normalized.length > PASSWORD_MAX_LENGTH) {
        output.write("Password must be at most 1024 characters.\n");
        continue;
      }
      const confirm = await ask("Confirm password: ", true);
      if (confirm !== first) {
        output.write("Passwords do not match.\n");
        continue;
      }
      password = first;
      break;
    }

    const credential: AuthCredential = {
      username,
      passwordHash: await hashPassword(password),
      ...(validatedHosts === undefined ? {} : { allowedHosts: validatedHosts }),
      ...(publicOrigins === undefined ? {} : { publicOrigins }),
    };
    await writeAuthFile(path, credential);
    output.write(`Wrote ${path}\n`);
    output.write("Password sign-in takes effect on the next server start.\n");
    return true;
  } finally {
    rl.close();
  }
}
