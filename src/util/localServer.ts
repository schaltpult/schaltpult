// How a client of the same user finds and joins the server that already uses a
// state directory. The server leaves its address and a random key in a private
// file there. Both sides prove that they know the key and neither sends it: a
// program that took the port of a crashed server learns nothing and is refused.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { fieldsOf } from "./guards.js";

export const LOCAL_SERVER_FILE = "server.json";
export const LOCAL_SIGN_IN_PATH = "/api/session/local";
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const ANSWER_TIMEOUT_MS = 5000;

/** Over the IPC channel to a client's own server: outlive me, and the answer. */
export const KEEP_MESSAGE = "schaltpult/keep";
export const KEPT_MESSAGE = "schaltpult/kept";

/** `pid` counts only while the server proves the key. */
export type LocalServerRecord = { origin: string; key: string; pid?: number };
export type LocalSignInRequest = { nonce: string; proof: string };

/** `origin` is part of the proof, so it cannot be relayed to another server. */
function proofOf(key: string, side: "client" | "server", origin: string, nonce: string): string {
  return createHmac("sha256", Buffer.from(key, "base64url")).update(`${side}\n${origin}\n${nonce}`).digest("base64url");
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function newLocalKey(): string {
  return randomBytes(32).toString("base64url");
}

/** The server's side: its own proof when the request proves the key. */
export function answerLocalSignIn(record: LocalServerRecord, body: unknown): string | undefined {
  const { nonce, proof } = fieldsOf(body);
  if (typeof nonce !== "string" || !SECRET.test(nonce) || typeof proof !== "string") return undefined;
  if (!same(proof, proofOf(record.key, "client", record.origin, nonce))) return undefined;
  return proofOf(record.key, "server", record.origin, nonce);
}

/** The record, only from a regular file that belongs to this user alone. */
export async function readLocalServer(stateDir: string): Promise<LocalServerRecord | undefined> {
  let text: string;
  try {
    const file = await open(join(stateDir, LOCAL_SERVER_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 4096 || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) return undefined;
      text = await file.readFile("utf8");
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
  let fields: Record<string, unknown>;
  try { fields = fieldsOf(JSON.parse(text)); } catch { return undefined; }
  const { version, origin, key, pid } = fields;
  if (version !== 1 || typeof origin !== "string" || typeof key !== "string" || !SECRET.test(key)) return undefined;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" || url.origin !== origin) return undefined;
  } catch {
    return undefined;
  }
  return { origin, key, ...(typeof pid === "number" && Number.isInteger(pid) && pid > 1 ? { pid } : {}) };
}

export type LocalResponse = { status: number; ok: boolean; json(): Promise<unknown> };
type Post = (path: string, request: { method: "POST"; json: unknown; timeoutMs: number }) => Promise<LocalResponse>;

/** `absent`: nothing there, or not our server. `silent`: something holds the
 * address but gives no answer in time, so it may still be our server. */
export async function signInLocally(record: LocalServerRecord, post: Post): Promise<"joined" | "absent" | "silent"> {
  const nonce = newLocalKey();
  const json: LocalSignInRequest = { nonce, proof: proofOf(record.key, "client", record.origin, nonce) };
  try {
    const response = await post(LOCAL_SIGN_IN_PATH, { method: "POST", json, timeoutMs: ANSWER_TIMEOUT_MS });
    if (!response.ok) return "absent";
    const { proof } = fieldsOf(await response.json());
    return typeof proof === "string" && same(proof, proofOf(record.key, "server", record.origin, nonce)) ? "joined" : "absent";
  } catch (error) {
    return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "silent" : "absent";
  }
}
