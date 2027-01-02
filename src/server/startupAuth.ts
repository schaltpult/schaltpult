// Startup credential resolution and stderr notices for the standalone entry.
// Pure over injected readers/paths so the restart-handoff rules are testable.

import type { AuthHandoff } from "./auth.js";
import {
  defaultAuthPath,
  parseAllowedHost,
  readAuthFile,
  readOptionalAuthFile,
  type AuthCredential,
} from "./authFile.js";
import { isLoopbackHost } from "../util/loopback.js";

type StartupAuthInput = {
  /** Explicit --auth-file / SCHALTPULT_AUTH_FILE value. */
  explicitAuthPath?: string;
  /** Restart handoff: when present the child never re-reads auth.json. */
  handoff?: { auth: AuthHandoff; host?: string; port: number };
  /** Effective bind host; omitted means the loopback default. */
  host?: string;
  port: number;
  portExplicit: boolean;
  /** Test seams; production uses the authFile readers and defaultAuthPath(). */
  defaultPath?: string;
  readExplicit?: (path: string) => Promise<AuthCredential>;
  readOptionalDefault?: (path: string) => Promise<AuthCredential | undefined>;
};

export async function resolveStartupCredential(input: StartupAuthInput): Promise<AuthCredential | undefined> {
  const readExplicit = input.readExplicit ?? readAuthFile;
  const readOptionalDefault = input.readOptionalDefault ?? readOptionalAuthFile;
  let credential: AuthCredential | undefined;
  if (input.handoff !== undefined) {
    credential = input.handoff.auth.credential;
  } else if (input.explicitAuthPath !== undefined) {
    credential = await readExplicit(input.explicitAuthPath);
  } else {
    credential = await readOptionalDefault(input.defaultPath ?? defaultAuthPath());
  }
  if (credential?.allowedHosts !== undefined) {
    const effectiveHost = input.host ?? input.handoff?.host ?? "127.0.0.1";
    const loopback = isLoopbackHost(effectiveHost, { stripBrackets: true });
    const effectivePort = input.handoff?.port ?? input.port;
    if (!loopback && input.handoff === undefined && (!input.portExplicit || input.port === 0)) {
      throw new Error("allowedHosts in auth.json requires an explicit --port with a non-zero port");
    }
    for (const entry of credential.allowedHosts) {
      const parsed = parseAllowedHost(entry);
      if (parsed === undefined) throw new Error(`allowedHosts entry is malformed: ${entry}`);
      if (!loopback && parsed.port !== effectivePort) {
        throw new Error(`allowedHosts entry ${entry} does not match the bound port ${effectivePort}`);
      }
    }
  }
  return credential;
}

/** The stderr warning for a non-loopback bind; undefined on loopback. */
export function networkExposureWarning(host: string): string | undefined {
  if (isLoopbackHost(host)) return undefined;
  return `warning: listening on non-loopback address ${host}; the server is reachable from the network. Bind 127.0.0.1 to keep it on this machine.`;
}

/** The stderr notices announced once after the listener is up. */
export function startupAuthNotices(credential: AuthCredential | undefined, effectiveHost: string): string[] {
  if (credential === undefined) return [];
  const notices = ["password sign-in enabled"];
  if (!isLoopbackHost(effectiveHost)) {
    notices.push("warning: password sign-in is over plain HTTP on a non-loopback address; traffic is visible on the network — use a VPN or SSH tunnel");
    if (credential.allowedHosts === undefined && credential.publicOrigins === undefined) {
      notices.push("warning: network-exposed bind without allowedHosts or publicOrigin in auth.json risks DNS rebinding; set one of them to close it");
    }
  } else if (credential.allowedHosts !== undefined) {
    notices.push("note: allowedHosts in auth.json has no effect on a loopback bind");
  }
  return notices;
}
