// Project-scoped consent store using the existing exact agent
// definition-identity encoding, including the definition's env keys and value
// digest. It adds the durable port members (`revoke`, `flush`) and the
// state-root adapter in consentFile.ts; the in-memory store below keeps
// identity-only semantics and is the default for callers with no state root
// (unit fixtures).

import {
  consentIdentity,
  encodeConsentIdentity,
  parseTrustedIdentity,
  sameConsentIdentity,
  type ConsentLaunchTuple,
} from "../storage/consentIdentity.js";

export type ProjectConsentStore = {
  /** Exact-tuple lookup: env keys and the env-value digest participate. */
  has(agentName: string, launchTuple: ConsentLaunchTuple): boolean;
  /** Commit a grant to memory immediately; a durable store queues the write. */
  grant(agentName: string, launchTuple: ConsentLaunchTuple): void;
  /** Withdraw exactly this tuple; unrelated grants are untouched. */
  revoke(agentName: string, launchTuple: ConsentLaunchTuple): void;
  /** Await every write issued so far. A rejected promise means the grant is
   * not durable; the caller that made it withdraws it with `revoke`. */
  flush(): Promise<void>;
  /** Encoded trusted grants, for tests/audit; never confers trust on readers. */
  grants(): readonly string[];
};

export function createProjectConsentStore(): ProjectConsentStore {
  const granted = new Set<string>();
  return {
    has(agentName, launchTuple) {
      const wanted = consentIdentity(agentName, launchTuple);
      for (const entry of granted) {
        const id = parseTrustedIdentity(entry);
        if (id !== null && sameConsentIdentity(id, wanted)) return true;
      }
      return false;
    },
    grant(agentName, launchTuple) {
      granted.add(encodeConsentIdentity(agentName, launchTuple));
    },
    revoke(agentName, launchTuple) {
      const wanted = consentIdentity(agentName, launchTuple);
      for (const entry of granted) {
        const id = parseTrustedIdentity(entry);
        if (id !== null && sameConsentIdentity(id, wanted)) granted.delete(entry);
      }
    },
    flush() {
      return Promise.resolve();
    },
    grants() {
      return [...granted];
    },
  };
}
