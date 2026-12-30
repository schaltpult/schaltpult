// The browser host's Agents snapshot assembly. Pure: every
// row is a function of host facts (catalog, canonical directory, capability
// cache, local entries, open sessions, consent, per-connection listing slots
// and one-shot statuses). The placeholder "history is unavailable" hint is
// gone; the shared session-tree model and projection decide the rows.
//
// The same projection carries the inline discovery consent
// block and the advertised sign-in methods. The consent block is the ONLY
// grant path — it states the literal command and argv plus the shipped
// warnings, and its revision is an opaque hash of the exact agent definition.

import { createHash } from "node:crypto";
import type {
  AgentsPermittedAction,
  AgentsRowAnnotation,
  AgentsRowConfirm,
  AgentsRowView,
  AgentsSnapshot,
} from "../agentsView/contract.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import type { SessionCapabilityRecord } from "../discovery/capabilityCache.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { SCOPE_LABELS } from "../presentation/scopeLabels.js";
import type { AuthMethodView } from "../connection/initializeTypes.js";
import { CONSENT_LOCAL_CODE_WARNING, CONSENT_NPX_NOTE } from "../discovery/consent.js";
import type { HistoryEntry } from "../chat/historyStore.js";
import type { ListingSlot } from "../host/historyDiscoveryCoordinator.js";
import { consentIdentity, type ConsentLaunchTuple } from "../storage/consentIdentity.js";
import { getOwnValue } from "../storage/dictionary.js";
import { projectAgentsSnapshot } from "../agentsView/projection.js";
import {
  forgetConfirmation,
  sessionLabel,
  type OpenSessionRef,
  type SessionTreeAuthMethod,
  type SessionTreeState,
} from "../sessionTree/model.js";

/** The actions this step can actually serve. */
export const BROWSER_AGENTS_ACTIONS: readonly AgentsPermittedAction[] = [
  "toggle-expand",
  "refresh",
  "copy-session-id",
  "forget-session",
  "delete-session",
  "load-more",
  "open-session",
  "consent",
  "authenticate",
  "retry",
  "add",
];

const CONSENT_PROMPT = "Allow this agent to list its saved sessions?";
const CONSENT_CONFIRM_LABEL = "Grant discovery access";
const CONSENT_CANCEL_LABEL = "Cancel grant";
const FORGET_CONFIRM_LABEL = COMMAND_COPY["history.forgetSession"].label;
const FORGET_CANCEL_LABEL = "Cancel forget";

/** The inline two-step confirmation for one local history entry. The prompt is
 * the shared model sentence for the entry's own label. */
function forgetAnnotation(entry: HistoryEntry): AgentsRowConfirm {
  return {
    kind: "forget",
    prompt: forgetConfirmation(sessionLabel(entry)),
    facts: [],
    notes: [],
    confirmLabel: FORGET_CONFIRM_LABEL,
    cancelLabel: FORGET_CANCEL_LABEL,
  };
}

/** Opaque, stable revision of one agent's exact agent definition. The client echoes it
 * back; the host recomputes and compares. Never the agent definition itself. */
export function agentsConsentRevision(
  agentName: string,
  launchTuple: ConsentLaunchTuple,
): string {
  return createHash("sha256")
    .update(`${agentName}\u0000${JSON.stringify(consentIdentity(agentName, launchTuple))}`)
    .digest("base64url");
}

/** The inline consent confirmation for one agent. Facts are literal: the
 * command and each argument joined by single spaces, and the project's
 * canonical directory. Env names and values never appear in the facts; only
 * the opaque revision hashes the definition's env identity. */
function consentAnnotation(
  agentName: string,
  launchTuple: ConsentLaunchTuple,
  canonicalDir: string,
): AgentsRowAnnotation {
  const confirm: AgentsRowConfirm = {
    kind: "consent",
    prompt: CONSENT_PROMPT,
    facts: [
      { label: "Runs", value: [launchTuple.command, ...(launchTuple.args ?? [])].join(" "), mono: true },
      { label: "Working directory", value: canonicalDir, mono: true },
    ],
    notes: launchTuple.command === "npx"
      ? [CONSENT_LOCAL_CODE_WARNING, CONSENT_NPX_NOTE]
      : [CONSENT_LOCAL_CODE_WARNING],
    confirmLabel: CONSENT_CONFIRM_LABEL,
    cancelLabel: CONSENT_CANCEL_LABEL,
    revision: agentsConsentRevision(agentName, launchTuple),
  };
  return { confirm };
}

/** Advertised methods as the session-tree state carries them: env is reduced
 * to variable NAMES here — the single place a method env object is touched,
 * and its values are never copied. */
export function toSessionTreeAuthMethods(
  methods: readonly AuthMethodView[],
): readonly SessionTreeAuthMethod[] | undefined {
  if (methods.length === 0) return undefined;
  return methods.map(method => ({
    id: method.id,
    name: method.name,
    type: method.type,
    ...(method.description !== undefined ? { description: method.description } : {}),
    ...(method.args !== undefined ? { args: [...method.args] } : {}),
    ...(method.env !== undefined ? { envNames: Object.keys(method.env) } : {}),
  }));
}

export type BuildAgentsSnapshotInput = {
  catalog: readonly CatalogEntry[];
  /** The project's canonical directory — the browser's only history folder. */
  historyCwd: string | undefined;
  capabilities: Record<string, SessionCapabilityRecord>;
  entries: HistoryEntry[];
  openSessions: OpenSessionRef[];
  consented: Record<string, boolean>;
  listings: Record<string, ListingSlot>;
  refreshing: Record<string, boolean>;
  deleting?: readonly OpenSessionRef[];
  authMethods?: Record<string, readonly SessionTreeAuthMethod[]>;
  /** Agents a listing can start for right now (live tier). */
  refreshable: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
  focusedRowId: string | null;
  permittedActions: readonly AgentsPermittedAction[];
  now: number;
  annotations?: Record<string, AgentsRowAnnotation>;
  /** One-shot statuses resolved from the first projection's rows. */
  statusAnnotations?: (rows: readonly AgentsRowView[]) => Record<string, AgentsRowAnnotation> | undefined;
};

export function buildAgentsSnapshot(input: BuildAgentsSnapshotInput): Omit<AgentsSnapshot, "rev"> {
  const state: SessionTreeState = {
    agents: input.catalog.map(entry => ({
      name: entry.name,
      displayName: entry.agentDefinition.displayName ?? entry.name,
      executable: entry.agentDefinition.command,
      ...(entry.agentDefinition.args !== undefined ? { args: [...entry.agentDefinition.args] } : {}),
    })),
    historyCwd: input.historyCwd,
    capabilities: input.capabilities,
    entries: input.entries,
    openSessions: input.openSessions,
    consented: input.consented,
    listings: input.listings,
    refreshing: input.refreshing,
    ...(input.deleting !== undefined ? { deleting: input.deleting } : {}),
    now: input.now,
    browser: true,
    ...(input.authMethods !== undefined ? { authMethods: input.authMethods } : {}),
  };
  const annotations: Record<string, AgentsRowAnnotation> = {};
  for (const entry of input.catalog) {
    annotations[`agent:${entry.name}`] = {
      refreshable: input.refreshable.has(entry.name),
      ...(entry.scope !== undefined ? { scopeLabel: SCOPE_LABELS[entry.scope] } : {}),
    };
  }
  if (input.historyCwd !== undefined) {
    for (const entry of input.catalog) {
      if (getOwnValue(input.consented, entry.name) === true) continue;
      annotations[`agent:${entry.name}:consent`] = consentAnnotation(entry.name, entry.agentDefinition, input.historyCwd);
    }
  }
  for (const [id, annotation] of Object.entries(input.annotations ?? {})) {
    annotations[id] = { ...(annotations[id] ?? {}), ...annotation };
  }
  const projectionArgs = {
    state,
    expandedAgents: input.expanded,
    focusedRowId: input.focusedRowId,
    ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
  };
  let projected = projectAgentsSnapshot(projectionArgs);
  // Forget is offered only for the local-source rows that actually rendered:
  // a live-listed row never carries it, and a shadowed local entry without a
  // row keeps no affordance.
  const forget: Record<string, AgentsRowAnnotation> = {};
  for (const row of projected.rows) {
    if (row.type !== "session" || row.source !== "local") continue;
    const entry = input.entries.find(candidate =>
      candidate.agentName === row.agentName
      && candidate.cwd === row.cwd
      && candidate.sessionId === row.sessionId);
    if (entry !== undefined) forget[row.id] = { confirm: forgetAnnotation(entry) };
  }
  if (Object.keys(forget).length > 0) {
    for (const [id, annotation] of Object.entries(forget)) {
      annotations[id] = { ...(annotations[id] ?? {}), ...annotation };
    }
    projected = projectAgentsSnapshot({ ...projectionArgs, annotations });
  }
  const statusAnnotations = input.statusAnnotations?.(projected.rows);
  if (statusAnnotations !== undefined && Object.keys(statusAnnotations).length > 0) {
    for (const [id, annotation] of Object.entries(statusAnnotations)) {
      annotations[id] = { ...(annotations[id] ?? {}), ...annotation };
    }
    projected = projectAgentsSnapshot({ ...projectionArgs, annotations });
  }
  return {
    rows: projected.rows,
    focusedRowId: projected.focusedRowId,
    permittedActions: input.permittedActions,
  };
}

