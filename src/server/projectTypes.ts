// The project runtime contract types, extracted from projects.ts so the
// per-runtime children (stoppedChats, failedWorkRecovery, ...) do not import
// their contract back from the parent module.

import type { ByteOwnership } from "../application/byteOwnership.js";
import type { ChatApplication } from "../application/chatApplication.js";
import type { HostAggregateDeps } from "../application/chatService.js";
import type {
  DiscardOutcome as FailedWorkDiscardOutcome,
  FailedWorkRow,
  FailedWorkStore,
  RecoveryDestination,
  RecoveryResolution,
} from "../application/failedWork.js";
import type { StopCapture } from "../application/stopGuard.js";
import type {
  RetainedDraft,
  StoppedWorkRecord,
  StoppedWorkSummary,
  RecoverOutcome,
  DiscardOutcome,
  RecoverCommit,
} from "../application/stoppedWork.js";
import type { SubmissionAcceptanceRecord } from "../application/submissionAcceptance.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import type { Log } from "../util/log.js";
import type { ChatDisplayStore } from "../wire/panelState.js";
import type { ProjectConsentStore } from "./consentStore.js";
import type { ProjectRecord } from "./projectCatalog.js";
import type { DiscoveryOperations } from "./discoveryOperations.js";
import type { ProjectHistoryStores } from "./historyDocuments.js";
import type { StandaloneAuthFlow } from "./standaloneAuth.js";
import type { TabContextStore } from "./tabContext.js";
import type { SharedReadStates } from "./sharedReadStates.js";
import type { OpenSessionRef } from "../sessionTree/model.js";

export type StopOutcome =
  | { kind: "unknown-chat" }
  /** A confirmation arrived with no pending decision (another tab answered). */
  | { kind: "stale" }
  | { kind: "closing" }
  | { kind: "decision"; status: "confirmation" | "duplicate" | "renewed"; capture: StopCapture }
  /** The still-queued rows captured before retirement (next reported separately). */
  | { kind: "stopped"; clearedQueued: number; clearedNext?: number }
  | { kind: "unconfirmed"; reason: string };

export type StopRequest = {
  kind: "request" | "confirm";
  tabId: string;
  chatId: string;
  draft: RetainedDraft;
};

/** The truthful result of one scoped removal retirement. */
export type ChatRetirement = {
  closed: string[];
  /** Chats whose process ownership may still be held. */
  failed: Array<{ chatId: string; reason: string }>;
};

export type RecoverRequest = {
  tabId: string;
  recordId: string;
  destination: RetainedDraft;
  commit: RecoverCommit;
  resolution?: "overwrite";
};

/** One chat-owned failed row appeared, or one was consumed. */
export type FailedWorkChange =
  | {
      kind: "added";
      chatId: string;
      itemId: string;
      outcome: "failed" | "uncertain";
      via: "queued" | "direct";
      ownerTabId: string;
      actionId: string;
    }
  | { kind: "removed"; chatId: string; itemId: string }
  /** V9 (D6c): a failed retry replaced the row's reason in place. */
  | { kind: "updated"; chatId: string; itemId: string };

/** The acting connection's own live draft destination. */
type FailedRecoveryLive = {
  destination: RecoveryDestination;
  commit(text: string): void;
};

export type FailedRecoverRequest = {
  tabId: string;
  chatId: string;
  itemId: string;
  recoveryId: string;
  resolution?: RecoveryResolution;
  expectedRevision?: number;
  live?: FailedRecoveryLive;
};

export type FailedDiscardRequest = {
  tabId: string;
  chatId: string;
  itemId: string;
  recoveryId: string;
};

/** V9 (D6c): an explicit resend of one uncertain row on the current session. */
export type FailedRetryRequest = FailedDiscardRequest;

export type FailedRetryResult =
  | { kind: "retried"; recoveryId: string; itemId: string; chatId: string }
  /** Waiting as a send-now next row; the failed row stays until insertion. */
  | { kind: "pending"; recoveryId: string; itemId: string; chatId: string }
  | { kind: "failed"; recoveryId: string; itemId: string; reason: string }
  | { kind: "refused"; recoveryId: string; itemId: string; reason: string }
  | { kind: "unknown"; recoveryId: string; itemId?: string };

/** The channel-facing recovery result. `refused` is the live-origin
 * case this connection does not present; it mutates nothing. */
export type FailedRecoveryOutcome =
  | {
      kind: "recovered";
      recoveryId: string;
      itemId: string;
      chatId: string;
      resolution: "direct" | RecoveryResolution;
      destination: "draft" | "retained";
      recordId?: string;
      text: string;
    }
  | {
      kind: "conflict";
      recoveryId: string;
      itemId: string;
      destinationRevision: number;
      destination: "draft" | "retained";
    }
  | { kind: "failed"; recoveryId: string; itemId: string; reason: string }
  /** A live round trip names the item it was asked about; a lost-response
   * lookup does not (the caller already knows it). */
  | { kind: "unknown"; recoveryId: string; itemId?: string }
  | { kind: "refused"; reason: "not-presented"; recoveryId: string };

export type FailedRecoveryStateOutcome =
  | FailedRecoveryOutcome
  | FailedWorkDiscardOutcome
  | Extract<FailedRetryResult, { kind: "retried" }>;

type ProjectRefusal = "not-absolute" | "not-found" | "not-directory" | "catalog-error" | "catalog-write-failed";

export type SelectResult =
  | { ok: true; projectId: string; canonicalDir: string; existed: boolean }
  | { ok: false; reason: ProjectRefusal; diagnostic?: string };

/**
 * Reopen by persisted identity. The saved canonical directory is
 * revalidated; a retargeted alias or a missing directory is a refusal, never a
 * silent re-point. A failed `lastOpenedAt` refresh still opens (the runtime is
 * real) but reports `persisted: false` plus the write diagnostic.
 */
export type AcquireResult =
  | { ok: true; record: ProjectRecord; runtime: ProjectRuntime }
  | { ok: false; reason: "unknown-project" | "project-missing" | "catalog-error" };

export type OpenResult =
  | { ok: true; record: ProjectRecord; persisted: boolean; diagnostic?: string }
  | { ok: false; reason: "unknown-project" | "project-missing" | "catalog-error" };

/** A row whose runtime is idle may be forgotten; anything in use refuses. */
export type ForgetOutcome =
  | { ok: true }
  | { ok: false; reason: "unknown-project" | "project-in-use" | "catalog-error" | "write-failed" };

/** The stopped-chat transaction surface of one project runtime. */
export type StoppedChatsContract = {
  /** The one stop transaction — guard decision, retention, retirement. */
  stop(request: StopRequest): Promise<StopOutcome>;
  /** Retire exactly the named chats without a stop decision. The same
   * retain-then-close sequence `stop` uses; a failed close is reported, never
   * swallowed, so the caller can refuse a configuration write. */
  retireAgentChats(name: string, chatIds: readonly string[]): Promise<ChatRetirement>;
  /** Withdraw a pending stop decision without destructive action. */
  cancelStop(chatId: string): boolean;
  /** The stop guard's number for this chat's pending question. */
  pendingStopQuestion(chatId: string): number | undefined;
  /** Owner-scoped summary of this tab's retained stopped work. */
  stoppedWork(tabId: string): StoppedWorkSummary[];
  /** Retain one view's own draft before retirement. */
  retainStopped(input: { tabId: string; chatId: string; draft: RetainedDraft }): StoppedWorkRecord | undefined;
  /** Owner-only lookup (a foreign tab id is indistinguishable from absent). */
  stoppedRecord(tabId: string, recordId: string): StoppedWorkRecord | undefined;
  /** Explicit recovery — commits before releasing the private source. */
  recoverStopped(request: RecoverRequest): RecoverOutcome;
  /** Explicit discard of one owned record. */
  discardStopped(tabId: string, recordId: string): DiscardOutcome;
  /** The still-queued rows captured at this chat's stop. */
  stopClearedCount(chatId: string): number;
  /** The send-now next rows captured at this chat's stop. */
  stopClearedNextCount(chatId: string): number;
};

/**
 * Explicit lifecycle: a runtime is `selected` the moment a canonical
 * directory is chosen; it becomes `active` only on separately consented
 * activation (the ChatApplication/facts are constructed then — never here).
 */
export type ProjectRuntime = {
  readonly projectId: string;
  readonly canonicalDir: string;
  /** The saved name of the project. */
  readonly displayName: string;
  lifecycle: () => "selected" | "active";
  consent: ProjectConsentStore;
  /** The live effective catalog for this project — the internal spawn
   * seam, env included. Reads the current resolver on every call — never a
   * per-connection snapshot. Browser projections strip env separately. */
  catalog(): CatalogEntry[];
  /** Discovery operations are owned by this runtime. Created
   * lazily by the composition root and retired with the runtime. */
  readonly discovery: DiscoveryOperations;
  /** This project's history/capability/options stores. Created lazily
   * over the composition root's documents (or memory when absent). */
  stores(): ProjectHistoryStores;
  /** The runtime-owned per-chat sign-in flow. Created once on
   * activation; shared by every tab viewing a chat. */
  auth(): StandaloneAuthFlow | undefined;
  /** The runtime-owned root title store. Rename writes here
   * once; browser drafts/unread stay per connection. Runtime-local — titles do
   * not survive a runtime restart. */
  titles(): Pick<ChatDisplayStore, "titleOf" | "setTitle">;
  /** The read state shared by every connection of this project and shown in
   * the project feed of the other projects. Runtime-local. */
  sharedReadStates(): SharedReadStates;
  /** Notified after a changed title write so every bound connection can
   * re-project its own roots snapshot. */
  onTitleChange(listener: (chatId: string) => void): () => void;
  /** Constructs the shared ChatApplication/facts on consented
   * activation — never at selection, never twice. */
  activate(deps: ActivationPorts): { application: ChatApplication; created: boolean };
  application(): ChatApplication | undefined;
  /** 47: one in-flight launch per agent in this project; root B may
   * start while root A launches. Many roots, one process each — a second
   * launch of the SAME agent while one is in flight must not spawn again. */
  beginLaunch(agentName: string): boolean;
  endLaunch(agentName: string): void;
  /** The runtime's stopped-chat transaction surface. */
  stoppedChats: StoppedChatsContract;
  /** Sessions with a delete in flight, shared by every tab of this project. */
  deletingSessions(): Set<OpenSessionRef>;
  /** This runtime's chat-owned failed work. */
  failedWorkRows(chatId: string): Array<FailedWorkRow & { bytesUnavailable?: true }>;
  onFailedWorkChange(listener: (change: FailedWorkChange) => void): () => void;
  /** Explicit recovery/discard of one
   * failed row. The destination is always this connection's own draft or
   * retained slot — never a caller-supplied tab. */
  recoverFailed(request: FailedRecoverRequest): FailedRecoveryOutcome;
  discardFailed(request: FailedDiscardRequest):
    | FailedWorkDiscardOutcome
    | { kind: "refused"; recoveryId: string; itemId: string; reason: string };
  /** V9 (D6c): resend an uncertain v2 row with its stored idempotency key. */
  /** `later` gets the final result after a `pending` one, exactly once. */
  retryFailed(request: FailedRetryRequest, later?: (result: FailedRetryResult) => void): Promise<FailedRetryResult>;
  /** Lost-response lookup: the memo of this tab's own recovery id. */
  failedRecoveryState(tabId: string, recoveryId: string): FailedRecoveryStateOutcome;
  /** A queued delivery settled under its acceptance owner. */
  onQueuedReceipt(listener: (record: SubmissionAcceptanceRecord) => void): () => void;
  /** Seam: the runtime-owned store itself (never evicted with a tab). */
  failedWork(): FailedWorkStore;
  /** The runtime-owned host byte store. Ids are opaque and
   * resolve only against the exact owner tuple; bytes never leave the host. */
  bytes(): ByteOwnership;
  /** Synchronously initiate retirement of every chat this runtime owns. */
  shutdown(): Promise<void>;
  /** A connection works with this project, or lists its agents, until the
   * result is called. */
  hold(): () => void;
  /** No application, connection, launch or listing needs this runtime. */
  idle(): boolean;
  /** The one tab-context store of this project runtime. */
  tabContexts(): TabContextStore;
  /** Release presentation/facts resources; never owns a process. */
  dispose(): void;
};

export type ActivationPorts = {
  catalog(): CatalogEntry[];
  createHostDeps(agentName: string, chatId: string): HostAggregateDeps;
  log: Log;
};
