// Canonical project identity and the runtime map. Selection is pure
// identity — it never spawns, and `process.cwd()` is never assumed.

import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { createProjectConsentStore, type ProjectConsentStore } from "./consentStore.js";
import type { ForgetResult, ProjectCatalog, ProjectRecord, TouchResult } from "./projectCatalog.js";
import { createChatApplication, type ChatApplication } from "../application/chatApplication.js";
import { createChatRegistry } from "../chat/chatRegistry.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import type { WorkingDirResult } from "../util/workingDir.js";
import { createStoppedWorkStore } from "../application/stoppedWork.js";
import type { SubmissionAcceptanceRecord } from "../application/submissionAcceptance.js";
import { createFailedWorkStore } from "../application/failedWork.js";
import {
  createByteOwnership,
  runtimeTagOf,
  type SubmissionOwner,
} from "../application/byteOwnership.js";
import { createShutdownDeadline, type ProcessOwnership } from "../host/processOwnership.js";
import { canonicalDirectoryState } from "../files/directoryState.js";
import type { DiscoveryOperations } from "./discoveryOperations.js";
import { createMemoryHistoryStores, type ProjectHistoryStores } from "./historyDocuments.js";
import type { StandaloneAuthFlow } from "./standaloneAuth.js";
import { createChatDisplayStore, type ChatDisplayStore } from "../wire/panelState.js";
import { createTabContextStore } from "./tabContext.js";
import { createEmitter } from "../util/emitter.js";
import type { Log } from "../util/log.js";
import { createStoppedChats } from "./stoppedChats.js";
import { createFailedWorkRecovery } from "./failedWorkRecovery.js";
import { clearRetiredChatScopes } from "../messages/messageCenter.js";
import type { ProjectMessageCenters } from "./messageCenters.js";


import type {
  ActivationPorts,
  FailedWorkChange,
  ForgetOutcome,
  AcquireResult, OpenResult,
  ProjectRuntime,
  SelectResult,
} from "./projectTypes.js";

export type ProjectRuntimes = ReturnType<typeof createProjectRuntimes>;

export function createProjectRuntimes(
  catalog: ProjectCatalog,
  options: {
    catalogFor?: (projectId: string) => CatalogEntry[];
    /** The consent store for one project. Defaults to the in-memory
     * store; the composition root hands in pre-loaded durable views. */
    consent?: (projectId: string) => ProjectConsentStore;
    /** Builds this runtime's discovery registry. Called once,
     * lazily, with the runtime's own consent store. */
    discoveryFor?: (projectId: string, canonicalDir: string, consent: ProjectConsentStore) => DiscoveryOperations;
    /** The composition root's project-scoped history documents. Absent
     * in hand-built runtimes, which fall back to in-memory stores. */
    documentsFor?: (projectId: string) => ProjectHistoryStores;
    /** Builds this runtime's standalone sign-in flow. Called
     * once on activation; never per view or connection. */
    authFor?: (projectId: string) => StandaloneAuthFlow;
    /** Cap override for this server's tab-context stores (test/evidence
     * seam); defaults to the documented TAB_CONTEXT_LIMITS. */
    tabContextLimits?: { maxDisconnected?: number; maxRetainedChars?: number };
    /** The server's per-start runtime identity. Each runtime
     * derives its byte-store tag from it; a previous start's ids therefore
     * classify as old-runtime. Absent (tests) mints a random tag. */
    runtimeId?: string;
    /** Per-project message centers cleared when a chat leaves the registry. */
    messages?: Pick<ProjectMessageCenters, "existing">;
  } = {},
) {
  const byCanonical = new Map<string, ProjectRuntime>();
  const byId = new Map<string, ProjectRuntime>();
  const activated = createEmitter<[ProjectRuntime]>();
  /** Forgotten, or about to be. Ids are never used again. */
  const gone = new Set<string>();

  /**
   * Build and register the one runtime for a persisted record. Synchronous by
   * design: both `select` and `open` resolve every await first, then take the
   * map lookup and insert in this single block so concurrent callers cannot
   * create a second runtime for the same project.
   */
  function createRuntime(record: ProjectRecord): ProjectRuntime {
    const projectId = record.id;
    const canonical = record.canonicalDir;
    let lifecycle: "selected" | "active" = "selected";
    let app: ChatApplication | undefined;
    let disposed = false;
    /** 47: in-flight launches by server-side agent name. */
    const launching = new Set<string>();
    const holds = new Set<symbol>();
    // The application is constructed once, but the effective catalog can be
    // replaced by any later activation (another tab/launcher). The captured
    // wrapper reads the latest provider, so a project is never frozen to the
    // first connection's single launched agent definition. Absent an activation, the
    // composition root's live resolver is the provider.
    let catalogProvider: () => CatalogEntry[] = () => options.catalogFor?.(projectId) ?? [];
    const stoppedWork = createStoppedWorkStore();
    // Chat-owned failed work beside stopped work, but
    // deliberately outside `onEvict` — a tab leaving never releases it.
    const failedWork = createFailedWorkStore();
    // Host-held upload bytes for this runtime. Released by the
    // explicit owner transitions and at runtime end — never on disconnect.
    const bytes = createByteOwnership(
      options.runtimeId === undefined ? {} : { runtimeTag: runtimeTagOf(options.runtimeId) },
    );
    const failedWorkListeners = createEmitter<[FailedWorkChange]>();
    /** V9 (D6c): rows with a resend in flight — single-winner per item. */
    const retrying = new Set<string>();
    const receiptListeners = createEmitter<[SubmissionAcceptanceRecord]>();
    // One runtime-owned title store. The returned view is the
    // only write path and fans the changed chatId out to every listener.
    const titleStore = createChatDisplayStore();
    const titleListeners = createEmitter<[string]>();
    const titles: Pick<ChatDisplayStore, "titleOf" | "setTitle"> = {
      titleOf: chatId => titleStore.titleOf(chatId),
      setTitle(chatId, title) {
        const before = titleStore.titleOf(chatId);
        titleStore.setTitle(chatId, title);
        if (before === title) return;
        titleListeners.emit(chatId);
      },
    };
    let discoveryOperations: DiscoveryOperations | undefined;
    let historyStores: ProjectHistoryStores | undefined;
    let authFlow: StandaloneAuthFlow | undefined;
    let unsubscribeChats: (() => void) | undefined;
    let unsubscribeChatScopes: (() => void) | undefined;
    // One tab-context store per runtime. Reclamation of
    // an evicted context releases its acceptance payloads and retained work.
    const tabContexts = createTabContextStore({
      projectId,
      ...(options.tabContextLimits ?? {}),
      onDraft: (token, chatId, text) => app?.service.noteDraft(chatId, token, text),
      externalChars: token => app?.service.acceptance().pendingTextChars(token) ?? 0,
      onEvict: context => {
        app?.service.acceptance().releaseOwner(context.token);
        for (const summary of stoppedWork.summaries(context.token)) stoppedWork.discard(context.token, summary.recordId);
        // Eviction is the existing visible context release and
        // frees only this tab's draft and retained owners.
        bytes.releaseTab(context.token);
        // Drop only this tab's outcome memo; the committed destination
        // (draft or retained record) is released by the same eviction path.
        failedWork.forgetTab(context.token);
      },
    });
    function discoveryOf(): DiscoveryOperations {
      if (discoveryOperations !== undefined) return discoveryOperations;
      const factory = options.discoveryFor;
      if (factory === undefined) throw new Error("project runtime has no discovery composition");
      discoveryOperations = factory(projectId, canonical, runtime.consent);
      return discoveryOperations;
    }
    function historyStoresOf(): ProjectHistoryStores {
      if (historyStores !== undefined) return historyStores;
      historyStores = options.documentsFor?.(projectId) ?? createMemoryHistoryStores(projectId);
      return historyStores;
    }
    const stoppedChats = createStoppedChats({ projectId, app: () => app, stoppedWork, bytes, tabContexts });
    const failedRecovery = createFailedWorkRecovery({
      projectId,
      app: () => app,
      failedWork,
      stoppedWork,
      bytes,
      failedWorkListeners,
      retrying,
      previousStoppedRecord: stoppedChats.previousStoppedRecord,
    });
    const runtime: ProjectRuntime = {
      projectId,
      canonicalDir: canonical,
      displayName: record.displayName,
      lifecycle: () => lifecycle,
      consent: options.consent?.(projectId) ?? createProjectConsentStore(),
      catalog: () => catalogProvider(),
      get discovery() {
        return discoveryOf();
      },
      stores: () => historyStoresOf(),
      auth: () => authFlow,
      titles: () => titles,
      onTitleChange(listener) {
        return titleListeners.on(listener);
      },
      activate(deps: ActivationPorts) {
        catalogProvider = deps.catalog;
        if (app !== undefined) return { application: app, created: false };
        const resolveCwd = async (): Promise<WorkingDirResult> => ({ dir: canonical });
        authFlow = options.authFor?.(projectId);
        app = createChatApplication({
          registry: createChatRegistry(),
          catalog: () => catalogProvider(),
          consent: runtime.consent,
          resolveCwd,
          createHostDeps: deps.createHostDeps,
          history: runtime.stores().recorder,
          unsent: runtime.stores().unsent,
          hostIdentity: { runtimeId: options.runtimeId ?? "", projectId },
          ...(authFlow !== undefined ? { auth: authFlow } : {}),
          // One capture path into the chat-owned store and
          // one settlement fan-out for queued receipts.
          onSubmissionSettled: settlement => {
            const added = failedWork.add({
              projectId,
              chatId: settlement.chatId,
              actionId: settlement.actionId,
              agentName: settlement.agentName,
              text: settlement.text,
              attachments: settlement.attachments,
              ...(settlement.reason !== undefined ? { reason: settlement.reason } : {}),
              ...(settlement.idempotencyKey !== undefined ? { idempotencyKey: settlement.idempotencyKey } : {}),
              outcome: settlement.outcome,
              via: settlement.via,
            });
            if (added.kind !== "added") return;
            // The chat-owned failed row now holds what
            // the submission held. A settlement that held nothing moves nothing.
            bytes.transferOwner(
              { kind: "submission", chatId: settlement.chatId, actionId: settlement.actionId },
              { kind: "failed", chatId: settlement.chatId, actionId: settlement.actionId },
            );
            failedWorkListeners.emit({
              kind: "added",
              chatId: settlement.chatId,
              itemId: added.item.itemId,
              outcome: settlement.outcome,
              via: settlement.via,
              ownerTabId: settlement.ownerTabId,
              actionId: settlement.actionId,
            });
          },
          onQueuedReceipt: record => {
            receiptListeners.emit(record);
          },
          // A settled-sent submission releases its bytes. The
          // action id is the owner key the channel transferred them to.
          onSubmissionSent: (chatId, actionId) => {
            const owner: SubmissionOwner = { kind: "submission", chatId, actionId };
            bytes.releaseOwner(owner);
          },
          // A queued item dropped by Remove, Clear or stop
          // releases exactly the bytes its submission owned.
          onSubmissionDropped: (chatId, actionId) => {
            const owner: SubmissionOwner = { kind: "submission", chatId, actionId };
            bytes.releaseOwner(owner);
          },
          log: deps.log,
        });
        // Registry membership removal retires the chat's flow
        // synchronously; a closed chat can never keep a live flow.
        let members = new Set(app.registry.all().map(entry => entry.chatId));
        unsubscribeChats = app.registry.onChatsChange(change => {
          const current = new Set(change.entries.map(entry => entry.chatId));
          for (const chatId of members) {
            if (current.has(chatId)) continue;
            authFlow?.retire(chatId);
            titleStore.retire(chatId);
            // No live destination remains for this chat's draft bytes.
            bytes.retireChat(chatId);
          }
          members = current;
        });
        unsubscribeChatScopes = clearRetiredChatScopes(app.registry, (scope) =>
          options.messages?.existing(projectId)?.clearScope(scope) ?? 0);
        lifecycle = "active";
        activated.emit(runtime);
        return { application: app, created: true };
      },
      application: () => app,
      beginLaunch(agentName) {
        if (launching.has(agentName)) return false;
        launching.add(agentName);
        return true;
      },
      endLaunch(agentName) {
        launching.delete(agentName);
      },
      stoppedChats,
      onFailedWorkChange(listener) {
        return failedWorkListeners.on(listener);
      },
      failedWorkRows: failedRecovery.failedWorkRows,
      recoverFailed: failedRecovery.recoverFailed,
      discardFailed: failedRecovery.discardFailed,
      retryFailed: failedRecovery.retryFailed,
      failedRecoveryState: failedRecovery.failedRecoveryState,
      onQueuedReceipt(listener) {
        return receiptListeners.on(listener);
      },
      failedWork: () => failedWork,
      bytes: () => bytes,
      shutdown() {
        // First: closing the chats empties their queues.
        const saving = historyStores?.unsent.close();
        // registry.shutdownAll clears membership and invokes every chat's
        // "shutdown" retirement in its synchronous prefix — kills start now.
        // A lazily created discovery registry is retired in the same tick.
        const discovering = discoveryOperations === undefined ? Promise.resolve() : discoveryOperations.shutdown();
        const chats = app === undefined ? Promise.resolve() : app.registry.shutdownAll({ kind: "await-retirement" });
        const flushing = runtime.stores().flush();
        return Promise.all([saving, discovering, chats, flushing]).then(() => {
          // Runtime end releases every remaining failed item.
          failedWork.dispose();
          // Runtime end releases every remaining host byte.
          bytes.dispose();
        });
      },
      hold() {
        const hold = Symbol();
        holds.add(hold);
        return () => { holds.delete(hold); };
      },
      idle: () => app === undefined && holds.size === 0 && launching.size === 0
        && (discoveryOperations === undefined || discoveryOperations.operations().length === 0),
      tabContexts: () => tabContexts,
      dispose() {
        if (disposed) return;
        disposed = true;
        tabContexts.dispose();
        unsubscribeChats?.();
        unsubscribeChats = undefined;
        unsubscribeChatScopes?.();
        unsubscribeChatScopes = undefined;
        titleListeners.clear();
        failedWork.dispose();
        bytes.dispose();
        failedWorkListeners.clear();
        receiptListeners.clear();
        try { authFlow?.dispose(); } catch { /* release is best-effort */ }
        authFlow = undefined;
        // shutdown() awaits on the coordinator path; a direct dispose still
        // initiates confirmed retirement instead of stranding a child.
        if (discoveryOperations !== undefined) void discoveryOperations.shutdown().catch(() => undefined);
        try { app?.dispose(); } catch { /* release is best-effort; ownership is separate */ }
      },
    };
    byCanonical.set(canonical, runtime);
    byId.set(projectId, runtime);
    return runtime;
  }

  /** A successful open whose durable timestamp refresh failed still opens. */
  function afterTouch(record: ProjectRecord, touch: TouchResult): OpenResult {
    if (touch.ok) return { ok: true, record: touch.record, persisted: true };
    const diagnostic = "diagnostic" in touch && touch.diagnostic !== undefined
      ? touch.diagnostic
      : "lastOpenedAt was not persisted";
    return { ok: true, record, persisted: false, diagnostic };
  }

  /**
   * Reopen a saved project by its persisted id. Only the saved
   * canonical directory is followed — `realpath` must match it exactly and
   * `stat` must report a directory. A retargeted alias or absent directory
   * refuses; it never re-points the record or follows the new target.
   */
  async function acquire(projectId: string): Promise<AcquireResult> {
    const snapshot = await catalog.load();
    if (snapshot.state !== "ready") return { ok: false, reason: "catalog-error" };
    const record = snapshot.projects.find(candidate => candidate.id === projectId);
    if (record === undefined) return { ok: false, reason: "unknown-project" };
    try {
      const canonical = await realpath(record.canonicalDir);
      if (canonical !== record.canonicalDir) return { ok: false, reason: "project-missing" };
      const info = await stat(canonical);
      if (!info.isDirectory()) return { ok: false, reason: "project-missing" };
    } catch {
      return { ok: false, reason: "project-missing" };
    }
    // Synchronous from here: lookup and insert cannot interleave.
    if (gone.has(projectId)) return { ok: false, reason: "unknown-project" };
    const runtime = byId.get(record.id) ?? byCanonical.get(record.canonicalDir) ?? createRuntime(record);
    return { ok: true, record, runtime };
  }

  return {
    /** Validated canonical selection; same canonical dir ⇒ same runtime, never a spawn. */
    async select(input: string): Promise<SelectResult> {
      if (typeof input !== "string" || input.length === 0 || !isAbsolute(input)) return { ok: false, reason: "not-absolute" };
      let canonical: string;
      try {
        canonical = await realpath(input);
      } catch {
        return { ok: false, reason: "not-found" };
      }
      let info;
      try {
        info = await stat(canonical);
      } catch {
        return { ok: false, reason: "not-found" };
      }
      if (!info.isDirectory()) return { ok: false, reason: "not-directory" };
      const existing = byCanonical.get(canonical);
      if (existing && !gone.has(existing.projectId)) {
        // Another server or an editor can have removed the record of a project in use.
        const snapshot = await catalog.load();
        if (snapshot.state === "ready" && !snapshot.projects.some(record => record.canonicalDir === canonical || record.id === existing.projectId)) {
          const restored = await catalog.ensureProject({ chosenPath: input, canonicalDir: canonical, id: existing.projectId });
          if (!restored.ok) return { ok: false, reason: restored.reason, diagnostic: restored.diagnostic };
        }
        return { ok: true, projectId: existing.projectId, canonicalDir: canonical, existed: true };
      }
      const ensured = await catalog.ensureProject({ chosenPath: input, canonicalDir: canonical });
      if (!ensured.ok) return { ok: false, reason: ensured.reason, diagnostic: ensured.diagnostic };
      // A concurrent selection of the same record may have won the insert while
      // the durable write resolved; never create a second runtime.
      const raced = byCanonical.get(canonical);
      if (raced !== undefined) return { ok: true, projectId: raced.projectId, canonicalDir: canonical, existed: true };
      createRuntime(ensured.record);
      return { ok: true, projectId: ensured.record.id, canonicalDir: canonical, existed: !ensured.created };
    },

    /** For a client that looks at a project without going there: the time it was
     * last opened stays. */
    acquire,
    async open(projectId: string): Promise<OpenResult> {
      const acquired = await acquire(projectId);
      if (!acquired.ok) return acquired;
      return afterTouch(acquired.record, await catalog.touchOpenedAt(projectId));
    },

    /**
     * Forget only a provably dead row. A runtime that something uses or a
     * directory still present at the canonical path is in use and refuses; the
     * row, and the runtime that only browsing left behind, go after the durable
     * write succeeded.
     */
    async forget(projectId: string): Promise<ForgetOutcome> {
      if (byId.get(projectId)?.idle() === false) return { ok: false, reason: "project-in-use" };
      const snapshot = await catalog.load();
      if (snapshot.state !== "ready") return { ok: false, reason: "catalog-error" };
      const record = snapshot.projects.find(candidate => candidate.id === projectId);
      if (record === undefined) return { ok: false, reason: "unknown-project" };
      // Same canonical-identity rule as open: a retargeted alias is dead.
      if (await canonicalDirectoryState(record.canonicalDir) === "available") return { ok: false, reason: "project-in-use" };
      // Checked again after the awaits; from here on nobody gets the runtime.
      const runtime = byId.get(projectId);
      if (runtime?.idle() === false) return { ok: false, reason: "project-in-use" };
      if (gone.has(projectId)) return { ok: false, reason: "unknown-project" };
      gone.add(projectId);
      let result: ForgetResult | undefined;
      try {
        result = await catalog.forget(projectId);
      } finally {
        if (result?.ok !== true) gone.delete(projectId);
      }
      if (result.ok) {
        if (runtime !== undefined) {
          byId.delete(projectId);
          byCanonical.delete(runtime.canonicalDir);
          runtime.dispose();
        }
        return { ok: true };
      }
      if (result.reason === "not-found") return { ok: false, reason: "unknown-project" };
      return { ok: false, reason: result.reason === "catalog-error" ? "catalog-error" : "write-failed" };
    },

    get(projectId: string): ProjectRuntime | undefined {
      return gone.has(projectId) ? undefined : byId.get(projectId);
    },
    /** Every selected runtime — shutdown must never skip a project. */
    all(): ProjectRuntime[] {
      return [...byId.values()];
    },
    /** The captured canonical dir stays fixed even if the path later disappears. */
    canonicalOf(projectId: string): string | undefined {
      return byId.get(projectId)?.canonicalDir;
    },
    size: () => byCanonical.size,
    /** A project got its application: `application()` answers from now on. */
    onActivated: (listener: (runtime: ProjectRuntime) => void): (() => void) => activated.on(listener),
  };
}

export type ShutdownUnit = {
  /** Synchronously initiates retirement of every owner this unit acquired. */
  shutdown(): Promise<void>;
  /** Release non-process resources; a failure is recorded, never swallowed. */
  dispose(): void;
};

export type ShutdownResult = {
  /** True only when the acquired inventory is empty after the bounded drain. */
  confirmed: boolean;
  /** Owners present when shutdown initiated (omitted owners are impossible). */
  initiated: number;
  /** Owners still acquired after drain/force — never claimed clean. */
  unconfirmed: number;
  projects: number;
  failures: string[];
};

export type ShutdownCoordinatorDeps = {
  ownership: Pick<ProcessOwnership, "size" | "killAll" | "forceAll" | "settled">;
  units(): ShutdownUnit[];
  log: Log;
  /** One effective budget for the whole drain; defaults to 3000 ms. */
  budgetMs?: number;
};

/**
 * The standalone shutdown. Ordinary kill initiation
 * for EVERY acquired owner happens synchronously before any await; unit
 * retirement initiations run in the same tick. The drain is bounded by ONE
 * referenced deadline whose expiry force-sweeps every still-acquired owner.
 * The result is explicit: a still-acquired owner is reported unconfirmed.
 */
export function createShutdownCoordinator(deps: ShutdownCoordinatorDeps): () => Promise<ShutdownResult> {
  let completion: Promise<ShutdownResult> | undefined;
  return () => {
    if (completion !== undefined) return completion;
    const failures: string[] = [];
    const units = deps.units();
    const initiated = deps.ownership.size();
    // Synchronous prefix: no owner waits behind presentation/storage work.
    deps.ownership.killAll();
    const initiations = units.map(unit => {
      try {
        return unit.shutdown();
      } catch (error) {
        failures.push(`shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
        return Promise.resolve();
      }
    });
    for (const unit of units) {
      try {
        unit.dispose();
      } catch (error) {
        failures.push(`dispose failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const deadline = createShutdownDeadline({
      budgetMs: deps.budgetMs ?? 3000,
      force: () => deps.ownership.forceAll(),
      log: deps.log,
    });
    const drain = async (): Promise<void> => {
      while (deps.ownership.size() > 0) {
        const settled = deps.ownership.settled();
        const timedOut = await Promise.race([
          settled.then(() => false),
          deadline.completion.then(() => true),
        ]);
        if (timedOut) return;
      }
    };
    completion = (async () => {
      // A hung unit is bounded by the SAME deadline as the ownership drain.
      await Promise.race([
        Promise.all([drain(), Promise.allSettled(initiations)]).then(() => undefined),
        deadline.completion,
      ]);
      deadline.cancel();
      const unconfirmed = deps.ownership.size();
      if (unconfirmed > 0) deps.log.error(`shutdown: ${unconfirmed} acquired owner(s) remain unconfirmed`);
      return { confirmed: unconfirmed === 0, initiated, unconfirmed, projects: units.length, failures };
    })();
    return completion;
  };
}
