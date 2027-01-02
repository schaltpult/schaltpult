// Shared webapp login credential file (`auth.json`): scrypt password hash,
// strict parse/validation, owner+mode checks via fstat, atomic 0600 writer.
// Errors never include file contents, the hash or a password.

import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { open, readFile, type FileHandle } from "node:fs/promises";
import { isIPv6 } from "node:net";
import { basename, dirname, join } from "node:path";
import { defaultConfigPath } from "./config.js";
import { writeAtomicFile } from "../storage/atomicDocumentFile.js";
import { isPlainObject } from "../util/guards.js";

export type AuthCredential = { username: string; passwordHash: string; allowedHosts?: string[]; publicOrigins?: string[] };

/** Shared username bound for setup and login; longer values are refused. */
export const USERNAME_MAX_LENGTH = 256;
/** Shared password bounds for setup and login, measured on the NFC form. */
export const PASSWORD_MIN_LENGTH = 16;
export const PASSWORD_MAX_LENGTH = 1024;

/** One canonical username form for setup and comparison: trim + NFC. */
export function normalizeUsername(username: string): string {
  return username.trim().normalize("NFC");
}

const SCRYPT_KEYLEN = 32;
const SCRYPT_SALT_LEN = 16;
// Fixed Node scrypt defaults (N=16384, r=8, p=1) — no tunable crypto knobs.
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
// Valid scrypt shape (16-byte salt, 32-byte hash) used for username-mismatch timing parity.
const DUMMY_PASSWORD_HASH = "scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export function defaultAuthPath(): string {
  return join(dirname(defaultConfigPath()), "auth.json");
}

function scryptAsync(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, SCRYPT_OPTIONS, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** Parses `scrypt$<base64url salt>$<base64url hash>`; undefined when malformed. */
export function parsePasswordHash(passwordHash: string): { salt: Buffer; hash: Buffer } | undefined {
  const parts = passwordHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return undefined;
  const [, saltText, hashText] = parts;
  if (!BASE64URL.test(saltText) || !BASE64URL.test(hashText)) return undefined;
  const salt = Buffer.from(saltText, "base64url");
  const hash = Buffer.from(hashText, "base64url");
  if (salt.length !== SCRYPT_SALT_LEN || hash.length !== SCRYPT_KEYLEN) return undefined;
  if (salt.toString("base64url") !== saltText || hash.toString("base64url") !== hashText) return undefined;
  return { salt, hash };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_LEN);
  const hash = await scryptAsync(password.normalize("NFC"), salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  const decoded = parsePasswordHash(passwordHash);
  const salt = decoded?.salt ?? Buffer.alloc(SCRYPT_SALT_LEN);
  const keylen = decoded?.hash.length ?? SCRYPT_KEYLEN;
  const actual = await scryptAsync(password.normalize("NFC"), salt, keylen);
  if (decoded === undefined) return false;
  return actual.length === decoded.hash.length && timingSafeEqual(actual, decoded.hash);
}

/** Always runs one scrypt so timing does not reveal whether the username matched. */
export async function verifyCredential(credential: AuthCredential, username: string, password: string): Promise<boolean> {
  const usernameMatches = normalizeUsername(username) === normalizeUsername(credential.username);
  const passwordMatches = await verifyPassword(password, usernameMatches ? credential.passwordHash : DUMMY_PASSWORD_HASH);
  return usernameMatches && passwordMatches;
}

/** Lowercase DNS name / compressed IPv6; undefined when URL parsing rejects it
 * (e.g. an all-digit name that is not a valid IPv4 number). */
function canonicalHost(host: string): string | undefined {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return undefined;
  }
}

/** Parses `host:port` (bracketed IPv6 allowed); undefined when malformed. */
export function parseAllowedHost(entry: string): { host: string; port: number } | undefined {
  if (entry.length === 0 || /\s/.test(entry)) return undefined;
  let host: string;
  let portText: string;
  if (entry.startsWith("[")) {
    const match = /^(\[[0-9A-Fa-f:.]+\]):([0-9]+)$/.exec(entry);
    if (match === null) return undefined;
    host = match[1]!;
    if (!isIPv6(host.slice(1, -1))) return undefined;
    portText = match[2]!;
  } else {
    const match = /^([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):([0-9]+)$/.exec(entry);
    if (match === null) return undefined;
    host = match[1]!;
    portText = match[2]!;
  }
  if (!/^(0|[1-9][0-9]*)$/.test(portText)) return undefined;
  const port = Number(portText);
  if (port < 1 || port > 65535) return undefined;
  const canonical = canonicalHost(host);
  if (canonical === undefined) return undefined;
  return { host: canonical, port };
}

/** The canonical `https://name[:port]` of a proxy in front; undefined when it is anything else. */
export function parsePublicOrigin(value: string): string | undefined {
  // Nothing after the address: a path would never match an Origin.
  const match = /^https:\/\/([^/?#@\s]+)\/?$/i.exec(value);
  if (match === null) return undefined;
  const authority = match[1]!;
  if ((parseAllowedHost(authority) ?? parseAllowedHost(`${authority}:443`)) === undefined) return undefined;
  return new URL(`https://${authority}`).origin;
}

/** Canonical addresses without repeats; undefined when one is malformed or there is none. */
function canonicalizePublicOrigins(values: readonly unknown[]): string[] | undefined {
  const origins = new Set<string>();
  for (const value of values) {
    const origin = typeof value === "string" ? parsePublicOrigin(value) : undefined;
    if (origin === undefined) return undefined;
    origins.add(origin);
  }
  return origins.size === 0 ? undefined : [...origins];
}

export function validatePublicOrigins(values: readonly string[], option = "--public-origin"): string[] {
  const origins = canonicalizePublicOrigins(values);
  // Never repeat the value: it may be a login link or hold a password.
  if (origins === undefined) throw new Error(`${option} needs an https address without a path, such as https://chat.example.com`);
  return origins;
}

function canonicalizeAllowedHosts(
  entries: readonly unknown[],
  invalidEntry: (entry: unknown, index: number) => string,
): string[] {
  const validated: string[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    const parsed = typeof entry === "string" ? parseAllowedHost(entry) : undefined;
    if (parsed === undefined) throw new Error(invalidEntry(entry, index));
    validated.push(`${parsed.host}:${parsed.port}`);
  }
  return validated;
}

export function validateAllowedHosts(entries: readonly string[]): string[] {
  if (entries.length === 0) throw new Error("allowedHosts must be a non-empty array of host:port entries");
  return canonicalizeAllowedHosts(
    entries,
    entry => `allowedHosts entry is not a valid host:port: ${String(entry)}`,
  );
}

/** Sync pure parse/validate of `auth.json`; `path` only labels errors. */
export function parseAuthFile(text: string, path?: string): AuthCredential {
  const label = path === undefined ? "auth file" : `auth file ${path}`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${label}: malformed JSON`);
  }
  if (!isPlainObject(parsed)) throw new Error(`${label}: must be a JSON object`);
  const allowedKeys = new Set(["version", "username", "passwordHash", "allowedHosts", "publicOrigin"]);
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) throw new Error(`${label}: unknown key ${key}`);
  }
  if (parsed.version !== 1) throw new Error(`${label}: unsupported version (expected 1)`);
  if (typeof parsed.username !== "string" || parsed.username.length === 0) {
    throw new Error(`${label}: username must be a non-empty string`);
  }
  if (typeof parsed.passwordHash !== "string") throw new Error(`${label}: passwordHash must be a string`);
  if (parsePasswordHash(parsed.passwordHash) === undefined) {
    throw new Error(`${label}: passwordHash must be scrypt$<salt>$<hash> with a 16-byte salt and 32-byte hash`);
  }
  let allowedHosts: string[] | undefined;
  if ("allowedHosts" in parsed) {
    const raw = parsed.allowedHosts;
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new Error(`${label}: allowedHosts must be a non-empty array of host:port entries`);
    }
    allowedHosts = canonicalizeAllowedHosts(raw, (_entry, index) => `${label}: allowedHosts[${index}] is not a valid host:port`);
  }
  let publicOrigins: string[] | undefined;
  if ("publicOrigin" in parsed) {
    const raw = parsed.publicOrigin;
    publicOrigins = canonicalizePublicOrigins(Array.isArray(raw) ? raw : [raw]);
    if (publicOrigins === undefined) throw new Error(`${label}: publicOrigin must be an https address without a path, or a non-empty list of them`);
  }
  return {
    username: parsed.username,
    passwordHash: parsed.passwordHash,
    ...(allowedHosts === undefined ? {} : { allowedHosts }),
    ...(publicOrigins === undefined ? {} : { publicOrigins }),
  };
}

async function readValidated(path: string, optional: boolean): Promise<AuthCredential | undefined> {
  let handle: FileHandle;
  try {
    handle = await open(path, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      if (optional) return undefined;
      throw new Error(`auth file not found: ${path}`);
    }
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (process.platform !== "win32") {
      if (!stat.isFile()) throw new Error(`auth file is not a regular file: ${path}`);
      if ((stat.mode & 0o777) !== 0o600) {
        throw new Error(`auth file ${path} must have mode 0600 (found ${(stat.mode & 0o777).toString(8).padStart(4, "0")})`);
      }
      const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
      if (uid !== undefined && stat.uid !== uid) {
        throw new Error(`auth file ${path} must be owned by the current user`);
      }
    }
    const text = await readFile(handle, "utf8");
    return parseAuthFile(text, path);
  } finally {
    await handle.close();
  }
}

export async function readAuthFile(path: string): Promise<AuthCredential> {
  const credential = await readValidated(path, false);
  // optional=false rejects ENOENT with the explicit not-found error.
  return credential as AuthCredential;
}

export async function readOptionalAuthFile(path: string): Promise<AuthCredential | undefined> {
  return readValidated(path, true);
}

function serializeAuthFile(credential: AuthCredential): string {
  return `${JSON.stringify({
    version: 1,
    username: credential.username,
    passwordHash: credential.passwordHash,
    ...(credential.allowedHosts !== undefined && credential.allowedHosts.length > 0
      ? { allowedHosts: credential.allowedHosts }
      : {}),
    // One address stays a plain string, which versions before the list read, too.
    ...(credential.publicOrigins === undefined || credential.publicOrigins.length === 0
      ? {}
      : { publicOrigin: credential.publicOrigins.length === 1 ? credential.publicOrigins[0] : credential.publicOrigins }),
  }, null, 2)}\n`;
}

export async function writeAuthFile(path: string, credential: AuthCredential): Promise<void> {
  await writeAtomicFile(dirname(path), basename(path), serializeAuthFile(credential), {
    mode: 0o600,
    enforceMode: true,
    latch: false,
  });
}

