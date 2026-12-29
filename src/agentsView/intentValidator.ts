// Host-owned pure Agents-view intent authorization:
// the narrow agents allowlist and the per-command predicates. Pure and
// synchronous — validated before any mutation or await. Every inbound webview
// message passes this gate before dispatch; malformed payloads are rejected
// with a reason, never coerced.

import type { AgentsIntent, AgentsIntentCommand } from "./contract.js";
import { AGENTS_COMMANDS } from "../protocol/intentSurface.js";
import { memberOf, nonEmptyString, reject as sharedReject, type Verdict } from "../protocol/intentVerdict.js";
import { strictUnknownKeyReason } from "../protocol/strictIntentKeys.js";
import { isPlainObject } from "../util/guards.js";

export const AGENTS_COMMAND_LIST = AGENTS_COMMANDS;



// Exhaustive both ways: a missing or an extra command is a compile error.
type CommandsMatch = [AgentsIntentCommand] extends [(typeof AGENTS_COMMAND_LIST)[number]]
  ? [(typeof AGENTS_COMMAND_LIST)[number]] extends [AgentsIntentCommand]
    ? true
    : never
  : never;
const commandsMatch: CommandsMatch = true;
void commandsMatch;

const ALLOWED_AGENTS_COMMANDS: ReadonlySet<string> = new Set<string>(AGENTS_COMMAND_LIST);

export type AgentsIntentVerdict = Verdict<AgentsIntent>;

/** One current host session row identity: the triple is the authority
 * for agents/open-session; exact string equality, never normalized. */
export type AgentsSessionRowFacts = {
  agentName: string;
  cwd: string;
  sessionId: string;
};

/** Host row membership the validator gates targeted intents on:
 * agent names, session ids and correlated session rows present in the CURRENT
 * fully-expanded host projection (rows hidden only by UI collapse still count). */
export type AgentsValidatorState = {
  agentNames: readonly string[];
  sessionIds: readonly string[];
  sessionRows: readonly AgentsSessionRowFacts[];
};

/** One current host session row must carry the exact triple. */
const SESSION_NOT_CURRENT = "session is not a current row for this agent and cwd";

export function isCurrentSessionRow(
  state: AgentsValidatorState,
  agentName: string,
  cwd: string,
  sessionId: string,
): boolean {
  return state.sessionRows.some(
    (r) => r.agentName === agentName && r.cwd === cwd && r.sessionId === sessionId,
  );
}

/** The shared session-triple parser; `fields` preserves each command's
 * rejection order. */
function sessionTriple(
  raw: Record<string, unknown>,
  fields: readonly ("agentName" | "cwd" | "sessionId")[],
): AgentsSessionRowFacts | AgentsIntentVerdict {
  const parsed: Partial<AgentsSessionRowFacts> = {};
  for (const field of fields) {
    const value = nonEmptyString(raw, field);
    if (typeof value !== "string") return value;
    parsed[field] = value;
  }
  return parsed as AgentsSessionRowFacts;
}

function reject(reason: string): AgentsIntentVerdict {
  return sharedReject(reason);
}

/** Strict key allowlist: any field beyond command + the named extras rejects.
 * The shared policy helper; the verdict shape is supplied here. */
function strictKeys(raw: Record<string, unknown>, allowed: readonly string[]): AgentsIntentVerdict | undefined {
  const reason = strictUnknownKeyReason(raw, allowed);
  return reason === undefined ? undefined : reject(reason);
}

/** A targeted intent's agentName: a non-empty string that is a current
 * snapshot agent row. */
function memberAgentName(raw: Record<string, unknown>, state: AgentsValidatorState): string | AgentsIntentVerdict {
  return memberOf(raw, "agentName", state.agentNames, "agentName is not a listed agent");
}

/** Bounded echo strings (methodId, revision) — 256 code units max,
 * no C0 control characters. */
const MAX_AGENTS_ECHO_LENGTH = 256;

function isBoundedEcho(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= MAX_AGENTS_ECHO_LENGTH
    && !/[\u0000-\u001f]/.test(value);
}

/** Optional bounded echo: absent → undefined; present must be bounded. */
function optionalEcho(raw: Record<string, unknown>, field: string): string | undefined | AgentsIntentVerdict {
  const v = raw[field];
  if (v === undefined) return undefined;
  if (!isBoundedEcho(v)) return reject(`invalid ${field}`);
  return v;
}

function isVerdict(v: unknown): v is AgentsIntentVerdict {
  return typeof v === "object" && v !== null && "accepted" in v;
}

/** Optional identity pair on copy/forget: both or neither; when present the
 * (agentName, cwd, sessionId) triple must be one CURRENT correlated row. */
function optionalSessionPair(
  raw: Record<string, unknown>,
  state: AgentsValidatorState,
  sessionId: string,
): { agentName?: string; cwd?: string } | AgentsIntentVerdict {
  const hasAgent = raw.agentName !== undefined;
  const hasCwd = raw.cwd !== undefined;
  if (!hasAgent && !hasCwd) return {};
  if (hasAgent !== hasCwd) return reject("agentName and cwd must be provided together");
  const agentName = nonEmptyString(raw, "agentName");
  if (typeof agentName !== "string") return agentName;
  const cwd = nonEmptyString(raw, "cwd");
  if (typeof cwd !== "string") return cwd;
  if (!isCurrentSessionRow(state, agentName, cwd, sessionId)) return reject(SESSION_NOT_CURRENT);
  return { agentName, cwd };
}

/** Validate an inbound agents webview message against the current snapshot
 * membership. Rejection happens before any host mutation. */
export function validateAgentsIntent(raw: unknown, state: AgentsValidatorState): AgentsIntentVerdict {
  if (!isPlainObject(raw)) return reject("malformed payload");
  const command = raw.command;
  if (typeof command !== "string") return reject("non-string command");
  if (!ALLOWED_AGENTS_COMMANDS.has(command)) return reject("unknown command");
  switch (command) {
    case "agents/ready":
    case "agents/choose-folder":
    case "agents/add": {
      const bad = strictKeys(raw, []);
      if (bad) return bad;
      return { accepted: true, intent: { command } };
    }
    case "agents/toggle-expand":
    case "agents/refresh":
    case "agents/edit":
    case "agents/remove":
    case "agents/load-more":
    case "agents/retry":
    case "agents/choose-folder-hint": {
      const agentName = memberAgentName(raw, state);
      if (typeof agentName !== "string") return agentName;
      const bad = strictKeys(raw, ["agentName"]);
      if (bad) return bad;
      return { accepted: true, intent: { command, agentName } };
    }
    case "agents/consent": {
      const agentName = memberAgentName(raw, state);
      if (typeof agentName !== "string") return agentName;
      const revision = optionalEcho(raw, "revision");
      if (isVerdict(revision)) return revision;
      const bad = strictKeys(raw, ["agentName", "revision"]);
      if (bad) return bad;
      return {
        accepted: true,
        intent: revision === undefined ? { command, agentName } : { command, agentName, revision },
      };
    }
    case "agents/authenticate": {
      const agentName = memberAgentName(raw, state);
      if (typeof agentName !== "string") return agentName;
      const methodId = optionalEcho(raw, "methodId");
      if (isVerdict(methodId)) return methodId;
      const bad = strictKeys(raw, ["agentName", "methodId"]);
      if (bad) return bad;
      return {
        accepted: true,
        intent: methodId === undefined ? { command, agentName } : { command, agentName, methodId },
      };
    }
    case "agents/copy-session-id":
    case "agents/forget-session": {
      const sessionId = memberOf(raw, "sessionId", state.sessionIds, "sessionId is not a listed session");
      if (typeof sessionId !== "string") return sessionId;
      const pair = optionalSessionPair(raw, state, sessionId);
      if (isVerdict(pair)) return pair;
      const bad = strictKeys(raw, ["sessionId", "agentName", "cwd"]);
      if (bad) return bad;
      return {
        accepted: true,
        intent: pair.agentName === undefined
          ? { command, sessionId }
          : { command, sessionId, agentName: pair.agentName, cwd: pair.cwd },
      };
    }
    case "agents/copy-result": {
      const triple = sessionTriple(raw, ["agentName", "cwd", "sessionId"]);
      if (isVerdict(triple)) return triple;
      const { agentName, cwd, sessionId } = triple;
      const outcome = raw.outcome;
      if (outcome !== "copied" && outcome !== "copy-failed") return reject("invalid outcome");
      const bad = strictKeys(raw, ["agentName", "cwd", "sessionId", "outcome"]);
      if (bad) return bad;
      if (!isCurrentSessionRow(state, agentName, cwd, sessionId)) return reject(SESSION_NOT_CURRENT);
      return { accepted: true, intent: { command, agentName, cwd, sessionId, outcome } };
    }
    case "agents/delete-session":
    case "agents/open-session": {
      const triple = sessionTriple(raw, ["agentName", "sessionId", "cwd"]);
      if (isVerdict(triple)) return triple;
      const { agentName, cwd, sessionId } = triple;
      const bad = strictKeys(raw, ["agentName", "sessionId", "cwd"]);
      if (bad) return bad;
      // One CURRENT row must carry all three fields. Independent
      // agent/session memberships never authorize an unrepresented combination.
      if (!isCurrentSessionRow(state, agentName, cwd, sessionId)) return reject(SESSION_NOT_CURRENT);
      return { accepted: true, intent: { command, agentName, cwd, sessionId } };
    }
  }
  return reject("unhandled command"); // unreachable: the allow-list is exhaustive
}
