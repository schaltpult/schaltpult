// Narrow, source-authorized adapters for
// the Agents-view history commands. Row arguments arriving from the palette
// or a rendered tree row are untrusted: shape AND current-source membership
// are validated before any destructuring or effect. Every adapter returns an
// explicit outcome; invalid invocations explain the current-row requirement
// instead of silently routing. vscode-free — all host seams are injected.
//
// 4G: a refusal is a typed `Failure` with a catalog code. The command boundary
// in the composition root turns it into a message (the panel's bar, or the
// native notification the palette has always shown when no panel is open).

import { runSessionDeletion, type SessionDeletionFlow } from "../application/sessionDeletionFlow.js";
import type { Failure } from "../messages/failure.js";
import { forgetConfirmation } from "../sessionTree/model.js";
import { nonEmptyString } from "../util/guards.js";

/** Explicit outcome vocabulary for the history row commands. */
export type HistoryCommandOutcome =
  | { ok: true; reason: "applied"; dir?: string }
  | { ok: false; reason: "cancelled" }
  | { ok: false; failure: Failure };

/** The untrusted palette/tree argument, read field-by-field — never trusted. */
type RowInput = {
  contextValue?: unknown;
  agentName?: unknown;
  cwd?: unknown;
  sessionId?: unknown;
  label?: unknown;
};

function rowOf(input: unknown): RowInput | undefined {
  return typeof input === "object" && input !== null ? (input as RowInput) : undefined;
}

const APPLIED = { ok: true, reason: "applied" } as const;
const INVALID = { ok: false, failure: { code: "history.forget-needs-row" } } as const;

// --- Forget: local-store rows only -----------------

export type ForgetSessionDeps = {
  entriesFor(agentName: string, cwd: string): Array<{ sessionId: string; title?: string; firstPrompt?: string }>;
  labelOf(entry: { sessionId: string; title?: string; firstPrompt?: string }): string;
  /** The host `ConfirmPort`: true only for the confirm label. */
  confirm(text: string, confirmLabel: string, options?: { cancelLabel?: string }): Promise<boolean>;
  forget(agentName: string, cwd: string, sessionId: string): void;
  /** Post-apply tree refresh. */
  applied(): void;
};

export async function forgetSession(
  input: unknown,
  deps: ForgetSessionDeps,
): Promise<HistoryCommandOutcome> {
  const row = rowOf(input);
  if (row?.contextValue === "acpSession.live") {
    return { ok: false, failure: { code: "history.forget-live" } };
  }
  if (
    row?.contextValue !== "acpSession.local"
    || !nonEmptyString(row.agentName) || !nonEmptyString(row.cwd) || !nonEmptyString(row.sessionId)
  ) {
    return INVALID;
  }
  const { agentName, cwd, sessionId } = row;
  const entry = deps.entriesFor(agentName, cwd).find((e) => e.sessionId === sessionId);
  if (entry === undefined) {
    return { ok: false, failure: { code: "history.forget-stale" } };
  }
  if (!(await deps.confirm(forgetConfirmation(deps.labelOf(entry)), "Forget", { cancelLabel: "Cancel" }))) {
    return { ok: false, reason: "cancelled" };
  }
  deps.forget(agentName, cwd, sessionId);
  deps.applied();
  return { ...APPLIED };
}

// --- Delete at the agent: both questions were answered in the row --------

export async function deleteSession(flow: SessionDeletionFlow): Promise<HistoryCommandOutcome> {
  const result = await runSessionDeletion(flow);
  if (result.status === "deleted") return { ...APPLIED };
  const code = result.status === "refused" ? "history.delete-refused" : "history.delete-failed";
  return { ok: false, failure: { code, params: { reason: result.reason } } };
}

// --- Copy Session ID: silent clipboard copy of the full id -------

export type CopySessionIdDeps = {
  /** May reject (or throw synchronously) when the clipboard write is refused. */
  copy(text: string): void | PromiseLike<void>;
};

export async function copySessionId(
  input: unknown,
  deps: CopySessionIdDeps,
): Promise<HistoryCommandOutcome> {
  const row = rowOf(input);
  if (
    (row?.contextValue !== "acpSession.local" && row?.contextValue !== "acpSession.live")
    || !nonEmptyString(row?.sessionId)
  ) {
    return { ok: false, failure: { code: "history.copy-needs-row" } };
  }
  try {
    await deps.copy(row.sessionId);
  } catch (cause) {
    return { ok: false, failure: { code: "history.copy-failed", cause } };
  }
  return { ...APPLIED };
}

// --- Load More: only the CURRENT target's pagination leaf -----

export function loadMoreSessions(
  input: unknown,
  deps: {
    /** The effective history folder (undefined = none resolved). */
    currentFolder(): string | undefined;
    /** Live listing target for (agentName, cwd), if a slot owns that cwd. */
    targetFor(agentName: string, cwd: string): unknown;
    loadMore(agentName: string, cwd: string): void;
  },
): HistoryCommandOutcome {
  const row = rowOf(input);
  if (!nonEmptyString(row?.agentName) || !nonEmptyString(row?.cwd)) {
    return { ok: false, failure: { code: "history.load-more-needs-row" } };
  }
  const { agentName, cwd } = row;
  if (cwd !== deps.currentFolder()) {
    return { ok: false, failure: { code: "history.load-more-stale" } };
  }
  if (deps.targetFor(agentName, cwd) === undefined) {
    return { ok: false, failure: { code: "history.load-more-unavailable" } };
  }
  deps.loadMore(agentName, cwd);
  return { ...APPLIED };
}

// --- Choose History Folder: the visible folder scope --------

export async function chooseHistoryFolder(deps: {
  pickFolder(): Promise<{ fsPath: string }[] | undefined>;
  choose(dir: string): void;
}): Promise<HistoryCommandOutcome> {
  const picked = await deps.pickFolder();
  const dir = picked?.[0]?.fsPath;
  if (!nonEmptyString(dir)) return { ok: false, reason: "cancelled" };
  deps.choose(dir);
  return { ok: true, reason: "applied", dir };
}
