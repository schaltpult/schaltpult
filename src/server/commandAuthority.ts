// -02: the one strict command-authority chain for the standalone view
// channel. Not a second policy: envelope authority is validated here against
// live server facts, then the shared intent validator (validatePanelIntent)
// authorizes the intent fields against the host view state. Unknown commands,
// unknown keys, foreign targets, disconnected leases, stale generations and
// unsupported child intents never reach dispatch — zero RPC/spawn/mutation.
//
// N-3: this module owns the types and the shared prologue. Each command's
// complete authorization (checks, payload parse, shared intent step, view
// gates, typed target) is one authorizer under ./authority/, registered in
// authority/registry.ts.

import type { PanelHostState } from "../wire/intentValidator.js";
import { childTargetOf, isChildPermittedOperation } from "../subagents/restrictedActions.js";
import { isPlainObject } from "../util/guards.js";
import { AUTHORIZERS } from "./authority/registry.js";
import { refuse, type Authorizer } from "./authority/shared.js";
import type { AuthorityCommand } from "../protocol/commandTable.js";

// 7C1: command facts and the sets derived from them live in ../commandTable.ts.
import {
  AUTHORITY_COMMANDS,
  CHILD_OWNED_AUTHORITY_COMMANDS,
  CLAIM_VS_BOUND_CARVE_OUTS,
  CONNECTION_LEVEL_COMMANDS,
  OVERVIEW_AUTHORITY_COMMANDS,
  isProjectOptional,
} from "../protocol/commandTable.js";
import type { AuthorityFacts, AuthorizedCommand, AuthorityVerdict } from "./authority/types.js";

/** The one classification of a command that may never
 * carry a child target — the shared allowlist plus the two declared surfaces
 * that own their child owner elsewhere. One source for the authority gate, the
 * refusal notice sink and the evidence sweeps. */
export function refusesChildTarget(command: string): boolean {
  return !isChildPermittedOperation(command)
    && !OVERVIEW_AUTHORITY_COMMANDS.has(command)
    && !CHILD_OWNED_AUTHORITY_COMMANDS.has(command);
}

/** The one refusal for an intent that names a child
 * target no command outside the shared allowlist may ever act on. Exported so
 * the exhaustive evidence suite can assert this gate — not a payload gate —
 * refused the whole command set. */
export const CHILD_TARGET_REFUSED_REASON = "child-targeted intent names a restricted operation";

// Compile-time guard (the table's keys define AuthorityCommand): the authorizer
// union and the command table name exactly the same commands.
type CommandNameChecks = [
  Exclude<AuthorizedCommand["command"], AuthorityCommand> extends never ? true : never,
  Exclude<AuthorityCommand, AuthorizedCommand["command"]> extends never ? true : never,
];
const commandNameChecks: CommandNameChecks = [true, true];
void commandNameChecks;

/**
 * The common authorization chain: the strict envelope and the shared prologue
 * (command membership, child-target allowlist, lease, tab, project claim,
 * bound project) run first and in this order; the command's own authorizer then
 * checks its live membership/generation/token/request-owner facts, parses its
 * payload, runs the shared intent validator where the command uses it and
 * returns the complete verdict. Refusals carry a reason and produce no effects.
 */
export function validateCommandAuthority(envelope: unknown, facts: AuthorityFacts, state: PanelHostState): AuthorityVerdict {
  if (!isPlainObject(envelope)) return refuse("malformed envelope");
  const command = envelope.command;
  if (typeof command !== "string") return refuse("non-string command");
  if (!AUTHORITY_COMMANDS.has(command)) return refuse(`unsupported command "${command}"`);
  // The shared child-target allowlist runs BEFORE any
  // lease, project, membership or view gate. An authority-only command (one
  // the shared panel validator never sees) cannot slip a child target through.
  // Child-permitted operations stay admissible here and are gated
  // by their own announced-child membership checks below. The overview family
  // is its own declared surface: its intents legitimately name a child row and
  // validateOverviewIntent owns that membership.
  if (childTargetOf(envelope) !== undefined && refusesChildTarget(command)) {
    return refuse(CHILD_TARGET_REFUSED_REASON);
  }
  const name = command as AuthorizedCommand["command"];
  const lease = facts.lease();
  if (lease !== "active") return refuse(`connection lease is ${lease}`);
  if (envelope.tabId !== undefined && envelope.tabId !== facts.tabId()) return refuse("foreign tab id");

  // A connection that browses the agents of a project does nothing else, and
  // nothing at all before that project is bound.
  if (facts.browsing?.() === true && command !== "tab/release"
    && (command === "agents/browse" || !command.startsWith("agents/") || facts.boundProjectId() === undefined)) {
    return refuse(`${command} on a connection that browses agents`);
  }

  // Project authority: every route except the connection-level commands.
  let projectId: string | null = null;
  // Read-only commands answer their own refusal so the claim reaches the handler.
  const claimVsBound = CLAIM_VS_BOUND_CARVE_OUTS.has(command);
  if (CONNECTION_LEVEL_COMMANDS.has(command)) {
    if (typeof envelope.projectId === "string") {
      // A clone never claims a project; the ticket is the only
      // authority that binds this connection.
      if (command === "tab/clone") return refuse("tab/clone never carries a project claim");
      if (!facts.projectExists(envelope.projectId)) return refuse("webview/ready for an unknown project");
      projectId = envelope.projectId;
    }
  } else {
    // Reading/authoring the global layer is project-less by design.
    const projectOptional = isProjectOptional(command, envelope.scope);
    const claimed = envelope.projectId;
    if (claimed === undefined || claimed === null || claimed === "") {
      if (!projectOptional) return refuse(`${command} without a project authority`);
    } else {
      if (typeof claimed !== "string") return refuse(`${command} without a project authority`);
      if (!claimVsBound && !facts.projectExists(claimed)) return refuse(`${command} for an unknown project`);
      projectId = claimed;
    }
  }

  // One connection, one project. A fully valid envelope for
  // another known project is refused before any per-command branch/target.
  const bound = facts.boundProjectId();
  if (!claimVsBound && bound !== undefined && projectId !== null && projectId !== bound) {
    return refuse("connection bound to another project");
  }

  // The table lists exactly the commands the union names (AuthorizedCommand),
  // so membership above makes the lookup total; the one cast re-widens the
  // per-command context the table types each entry with.
  const authorize = AUTHORIZERS[name] as Authorizer;
  const base = { command: name, facts, state, bound };
  return authorize(envelope, projectId === null ? { ...base, projectId: null } : { ...base, projectId });
}
