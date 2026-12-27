// First-launch consent remembered per workspace + agent definition identity.
// Re-asks whenever the command, args or own env change; the old fingerprint
// remains valid only for the old agent definition. Decline records nothing.

import {
  consentIdentity,
  encodeConsentIdentity,
  parseTrustedIdentity,
  sameConsentIdentity,
  type ConsentLaunchTuple,
} from "../storage/consentIdentity.js";
import { createVersionedWriter, type Latchable, type VersionedWriter } from "../storage/versionedWriter.js";
import { noopLog, type Log } from "../util/log.js";


/** Storage seam over `context.workspaceState` — per-workspace by construction. */
export type WorkspaceStateLike = {
  get(key: string): unknown;
  update(key: string, value: unknown): Thenable<void> | void;
};

const STORAGE_KEY = "consentedAgents";

/**
 * The consent re-check: do two launch definitions of the same agent have one
 * identity? Uses the structured identity the consent store itself compares
 * with (`has`), so a field added to the identity cannot be forgotten here.
 * The definition's own `env` participates; `protocol` does not.
 */
export function sameLaunchIdentity(
  agentName: string,
  a: ConsentLaunchTuple,
  b: ConsentLaunchTuple,
): boolean {
  return sameConsentIdentity(consentIdentity(agentName, a), consentIdentity(agentName, b));
}

export type ConsentStore = {
  has(agentName: string, launchTuple: ConsentLaunchTuple): boolean;
  grant(agentName: string, launchTuple: ConsentLaunchTuple): void;
  /** Withdraw exactly this definition's consent. */
  revoke(agentName: string, launchTuple: ConsentLaunchTuple): void;
  /** Await every durable write so far; rejects with captured failures. */
  flush(): Promise<void>;
};

export type ConsentStoreDeps = {
  log?: Log;
  /** Fired after a grant was written — while `has()` already answers true for
   * it — so the host re-evaluates whatever the consent gate held back (the
   * history listing); never fires for a read or a flush. */
  onGranted?(agentName: string, launchTuple: ConsentLaunchTuple): void;
};

function readEntries(state: WorkspaceStateLike): unknown[] {
  const raw = state.get(STORAGE_KEY);
  return Array.isArray(raw) ? raw : [];
}

export function createConsentStore(
  workspaceState: WorkspaceStateLike,
  deps: ConsentStoreDeps = {},
): ConsentStore & Latchable {
  const writer: VersionedWriter = createVersionedWriter({
    update: (key, value) => workspaceState.update(key, value),
    log: deps.log ?? noopLog,
  });
  return {
    has(agentName, launchTuple) {
      // Only versioned new-format entries confer trust; legacy records
      // stay on disk but never satisfy the new identity (pre-decision).
      const wanted = consentIdentity(agentName, launchTuple);
      return readEntries(workspaceState).some((e) => {
        const id = parseTrustedIdentity(e);
        return id !== null && sameConsentIdentity(id, wanted);
      });
    },
    grant(agentName, launchTuple) {
      // discard-confirmed: first grant after upgrade drops legacy entries
      const all = readEntries(workspaceState).filter((e) => parseTrustedIdentity(e) !== null);
      const encoded = encodeConsentIdentity(agentName, launchTuple);
      if (!all.some((e) => e === encoded)) all.push(encoded);
      writer.write(STORAGE_KEY, all);
      deps.onGranted?.(agentName, launchTuple);
    },
    revoke(agentName, launchTuple) {
      const wanted = consentIdentity(agentName, launchTuple);
      const all = readEntries(workspaceState);
      const kept = all.filter((e) => {
        const id = parseTrustedIdentity(e);
        return id === null || !sameConsentIdentity(id, wanted);
      });
      if (kept.length !== all.length) writer.write(STORAGE_KEY, kept);
    },
    flush() {
      return writer.flush();
    },
    latch() {
      writer.latch();
    },
  };
}

// --- Consent wording — rendered by the inline card only. ---

/** Local-code warning: the agent executes commands on this machine. */
export const CONSENT_LOCAL_CODE_WARNING =
  "This agent runs local code on your machine: it can read and modify files and execute commands in the chosen working directory.";

/**
 * npx/`@latest` note — applies to user-added npx-based agent definitions only.
 */
export const CONSENT_NPX_NOTE =
  "Agents launched with npx may download code on each run; npx @latest versions can change without notice.";
