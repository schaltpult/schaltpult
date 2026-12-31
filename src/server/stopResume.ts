// Q-10: the stop and resume cluster out of attachView — applying a stop outcome,
// rehydrating the tab surface after a resume, and the granted launch. The moved
// bodies are the pre-extraction text; only closure access became the destructured
// `ctx` below. The cluster reads only the shared `ConnectionState` (`ctx.conn`) and
// the presentation callbacks; it owns no closure state. No module-scope mutable state.

import type { ServerFrame } from "../wire/standaloneFrames.js";
import type { ProjectRuntime, ActivationPorts } from "./projectTypes.js";
import type { StandalonePorts } from "./standalonePorts.js";
import type { StopCapture } from "../application/stopGuard.js";
import { entryFor, type CatalogEntry } from "../discovery/catalog.js";
import type { HostMessage } from "../wire/protocol.js";
import type { ConsentPending } from "./handlers/launchConsent.js";
import type { ConsentLaunchTuple } from "../storage/consentIdentity.js";
import type { TabContext } from "./tabContext.js";
import type { ConnectionState } from "./connectionState.js";
import type { ConnectionAccess } from "./connectionAccess.js";
import type { ChatApplication } from "../application/chatApplication.js";
import { noticeFrame } from "../messages/noticeFrames.js";
import {
  deliveryStatusKey,
  raiseStopCloseFailed,
  raiseStopStopped,
  raiseStopSuccessor,
  raiseStopSuccessorLauncher,
  raiseTabStatus,
  stopStatusKey,
  tabStatusKey,
} from "../messages/deliveryMessages.js";
import { childRowOf } from "../agentOverview/treeProjection.js";
import { childNodeOf } from "../subagents/childNode.js";
import { composeChildRecovery } from "../host/childRecoveryCopy.js";
import { finishStop, stopNeedsConfirmation, stopOrderOf } from "./stopFlowState.js";
import {
  continueStartFailure,
  type ContinuePayload,
} from "../application/continueWith.js";
import { CONTINUE_TEXT_LIMIT, joinContinueDraft } from "../domain/continueWith.js";
import { messageText } from "../messages/catalog.js";

import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";
import { secretRedactor } from "../util/secretRedactor.js";
export type StopResumeCtx = {
  /** The facts this connection shares with its handler modules (N-2). */
  readonly conn: ConnectionState;
  readonly deps: {
    readonly ports: StandalonePorts;
    catalogFor(projectId: string | undefined): CatalogEntry[];
  };
  readonly tabId: string;
  send(message: ServerFrame): void;
  log: Log;
  postWelcome(): void;
  postStopped(chatId: string, clearedQueued?: number, clearedNext?: number): void;
  postFailedWork(chatId: string): void;
  publishRoots(): void;
  consentPending(): ConsentPending | undefined;
  sameLaunchTuple(entry: CatalogEntry | undefined, agentDefinition: ConsentLaunchTuple): boolean;
  consentMessage(runtime: ProjectRuntime, pending: ConsentPending): HostMessage & { t: "view"; view: "consent" };
  presentLiveChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string, startId?: string): void;
  presentResumedChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void;
  presentChild(runtime: ProjectRuntime, application: ChatApplication, chatId: string, childId: string, recovery?: "auto" | "defer", restored?: boolean): void;
  presentSuccessor(endedChatId: string, order: readonly string[], runtime: ProjectRuntime, application: ChatApplication): string | undefined;
  activationPorts(runtime: ProjectRuntime): ActivationPorts;
  ensureFactsSubscribed(runtime: ProjectRuntime, application: ChatApplication): void;
  ensureAuthSubscribed(runtime: ProjectRuntime): void;
  recordLaunchOutcome(
    launch: NonNullable<TabContext["launch"]>,
    outcome: NonNullable<NonNullable<TabContext["launch"]>["outcome"]>,
  ): boolean;
  stopConsequences(capture: StopCapture): string[];
} & Pick<ConnectionAccess, "show" | "cover" | "pendingRuntime" | "statusSinkFor" | "actingSinkFor" | "messageSinkOf">;

export function createStopResume(ctx: StopResumeCtx) {
  const {
    conn, deps, tabId, send, log, show, cover, postWelcome, postStopped, postFailedWork, publishRoots,
    pendingRuntime, statusSinkFor, actingSinkFor, consentPending, sameLaunchTuple, consentMessage,
    presentLiveChat, presentResumedChat, presentChild, presentSuccessor, activationPorts,
    ensureFactsSubscribed, ensureAuthSubscribed, recordLaunchOutcome, stopConsequences,
    messageSinkOf,
  } = ctx;

  /** A continue problem in the message bar of the source chat; logged when there is no center. */
  function raiseContinueFailure(runtime: ProjectRuntime, sourceChatId: string, reason: string): void {
    const problem = continueStartFailure(reason);
    const sink = messageSinkOf(runtime.projectId);
    if (sink === undefined) log.warn(`channel: ${problem.text}`);
    else sink.raise(problem.code, { kind: "chat", chatId: sourceChatId }, problem.params, { targetTabId: tabId });
  }

  /** Join a continue's conversation before the new chat's draft. */
  function applyContinueDraft(runtime: ProjectRuntime, chatId: string, continuation: ContinuePayload): void {
    const entry = runtime.application()?.registry.get(chatId);
    if (entry === undefined) return;
    const display = conn.viewContext.displayStore;
    const joined = joinContinueDraft(continuation.text, display.draftOf(chatId));
    if (!joined.joined) {
      entry.chat.appendNotice(messageText("continue.draft-exists", { limit: joined.limit }), "warning");
      return;
    }
    display.setDraft(chatId, joined.text);
    if (continuation.cut) {
      entry.chat.appendNotice(messageText("continue.cut", { limit: CONTINUE_TEXT_LIMIT }), "warning");
    }
    if (conn.lease !== "active") return;
    publishRoots();
    if (conn.view === "show-chat" && conn.focusedChatId === chatId) {
      send({ t: "draft-recovered", chatId, text: continuation.text, source: "continue" });
    }
  }

  /** Show one child of a chat this connection just presented. A child that is
   * gone keeps the root and says so; it is never a silent redirect. */
  function restoreChild(runtime: ProjectRuntime, application: ChatApplication, chatId: string, childId: string): void {
    const entry = application.registry.get(chatId);
    if (entry === undefined) return;
    const tree = entry.chat.subagentTree();
    const row = childRowOf(tree, childId);
    const node = childNodeOf(entry.chat, childId);
    if (row !== undefined && node !== undefined) {
      presentChild(runtime, application, chatId, childId, "defer", true);
    } else {
      send(noticeFrame("child.recovery", { text: composeChildRecovery({ kind: "unreachable" }) }, { chatId, tone: "warning" }));
    }
  }

  /** Rehydrate the tab's surface after a resume. A launch
   * outcome is consumed first, then the recorded surface: an ended root is
   * named and never replaced, a still-valid consent is re-posted, and a
   * launcher stays a launcher. */
  function resumeSurface(runtime: ProjectRuntime, application: ChatApplication | undefined, mountedChatId: string | undefined): void {
    if (conn.context === undefined) return;
    const launch = conn.context.launch;
    if (launch !== undefined) {
      const source = launch.sourceChatId;
      /** A replacement that did not start leads back to its source chat. */
      const showSource = (): boolean => {
        if (source === undefined || application?.registry.get(source) === undefined) return false;
        presentLiveChat(runtime, application, source);
        return true;
      };
      // An unfinished attempt is reset without a presentation or cancel.
      conn.context.launch = undefined;
      const outcome = launch.outcome;
      delete launch.outcome;
      // The tab had already moved to another chat before it disconnected.
      const surface = conn.context.surface;
      const movedOn = launch.chatId !== undefined && surface.kind === "chat" && surface.chatId !== launch.chatId;
      if (outcome?.kind === "failed" && movedOn) send(outcome.notice);
      if (!movedOn && outcome?.kind === "started" && application !== undefined && application.registry.get(outcome.chatId) !== undefined) {
        presentLiveChat(runtime, application, outcome.chatId, launch.startId);
        return;
      }
      if (!movedOn && outcome?.kind === "failed") {
        if (!showSource()) {
          show({ kind: "launcher" });
          postWelcome();
        }
        send(outcome.notice);
        return;
      }
      // No outcome: the attempt never completed. A provisional chat it
      // registered is not presented — the attempt resets.
      if (launch.chatId !== undefined && conn.context.surface.kind === "chat" && conn.context.surface.chatId === launch.chatId) {
        if (showSource()) return;
        show({ kind: "launcher" });
        postWelcome();
        return;
      }
    }
    const surface = conn.context.surface;
    if (surface.kind === "consent") {
      const pending = consentPending();
      const current = pending === undefined
        ? undefined
        : entryFor(deps.catalogFor(runtime.projectId), pending.agentName);
      // Still valid and unresolved elsewhere → the same card again.
      if (pending !== undefined && current !== undefined && sameLaunchTuple(current, pending.agentDefinition) && !runtime.consent.has(current.name, current.agentDefinition)) {
        cover("consent");
        send(consentMessage(runtime, pending));
        return;
      }
      show({ kind: "launcher" });
      postWelcome();
      return;
    }
    if (surface.kind === "chat" && application !== undefined && application.registry.get(surface.chatId) !== undefined) {
      // In place when the client says it is mounted.
      if (mountedChatId === surface.chatId) presentResumedChat(runtime, application, surface.chatId);
      else presentLiveChat(runtime, application, surface.chatId);
      // The child scope is restored from this tab's
      // host surface, revalidated against the live/retained tree.
      if (surface.childId !== undefined) restoreChild(runtime, application, surface.chatId, surface.childId);
      return;
    }
    if (surface.kind === "stopped" && surface.seen === true) {
      // This tab was present when the root ended (it may have initiated
      // the stop). Restore the launcher with its retained-work controls — the
      // "ended while this tab was away" claim would be false.
      const title = surface.title ?? surface.chatId;
      show({ kind: "stopped", chatId: surface.chatId, title });
      postStopped(surface.chatId);
      // A resumed stopped surface rehydrates the chat's
      // failed work after its stop frame.
      postFailedWork(surface.chatId);
      postWelcome();
      return;
    }
    if (surface.kind === "chat" || surface.kind === "stopped") {
      // The selected root ended while away. Name it, present its
      // stopped surface, and never auto-select another root.
      const title = surface.title ?? surface.chatId;
      show({ kind: "stopped", chatId: surface.chatId, title });
      send({ t: "tab/ended", chatId: surface.chatId, title });
      // The selected root ended while this tab was away (4C): the short
      // sentence once; the ended surface keeps the title.
      const tabSink = statusSinkFor(conn.boundProjectId);
      if (tabSink !== undefined) raiseTabStatus(tabSink, tabStatusKey(tabId), "tab.ended-while-away", tabId);
      postStopped(surface.chatId);
      postFailedWork(surface.chatId);
      return;
    }
    // The launcher surface is restored verbatim.
    show({ kind: "launcher" });
    postWelcome();
  }

  async function startGranted(
    runtime: ProjectRuntime,
    entry: CatalogEntry,
    startId?: string,
    continuation?: ContinuePayload,
  ): Promise<void> {
    /** Back to the chat the continue came from, when it is still live. */
    const restoreSource = (): boolean => {
      if (continuation === undefined) return false;
      const application = runtime.application();
      if (application === undefined || application.registry.get(continuation.sourceChatId) === undefined) return false;
      presentLiveChat(runtime, application, continuation.sourceChatId);
      return true;
    };
    // 47: one in-flight launch per agent in this project. A duplicate
    // launch is a notice with zero additional spawns and no view change — the
    // current selection stays exactly as it is.
    if (!runtime.beginLaunch(entry.name)) {
      log.warn(`channel: launch refused — ${entry.name} is already starting in this project`);
      if (continuation !== undefined) {
        raiseContinueFailure(runtime, continuation.sourceChatId, `${entry.agentDefinition.displayName ?? entry.name} is already starting in this project`);
        if (conn.view === "consent" && !restoreSource()) {
          show({ kind: "launcher" });
          postWelcome();
        }
      } else {
        send(noticeFrame("launch.already-starting", { agent: entry.agentDefinition.displayName ?? entry.name }));
      }
      if (continuation === undefined && conn.view === "consent") {
        show({ kind: "launcher" });
        postWelcome();
      }
      return;
    }
    cover("starting");
    /** An agent's error can repeat its launch values. */
    const told = (error: unknown): string => secretRedactor(entry.agentDefinition)(errorMessage(error));
    // The launch attempt lives with the tab context, so a
    // disconnected tab can learn its outcome on resume.
    const launch: NonNullable<TabContext["launch"]> = {
      agentName: entry.name,
      ...(startId !== undefined ? { startId } : {}),
      ...(continuation !== undefined ? { sourceChatId: continuation.sourceChatId } : {}),
    };
    if (conn.context !== undefined) conn.context.launch = launch;
    // The user may open another chat, consent card or launch while this one
    // starts. The outcome then only reports; it never moves the view.
    const movedOn = (): boolean => {
      if (conn.view === "consent") return true;
      if (conn.view === "transitioning") return conn.context?.launch !== undefined && conn.context.launch !== launch;
      return (conn.view === "show-chat" || conn.view === "show-child") && conn.focusedChatId !== launch.chatId;
    };
    const presentFailure = (reason: string): void => {
      const keepView = movedOn();
      const notice = continuation === undefined
        ? noticeFrame("launch.failed", { reason })
        : noticeFrame("continue.failed", { reason });
      const recorded = recordLaunchOutcome(launch, { kind: "failed", notice });
      if (!recorded) {
        if (continuation === undefined) send(notice);
        else raiseContinueFailure(runtime, continuation.sourceChatId, reason);
      }
      if (keepView) return;
      if (restoreSource()) return;
      show({ kind: "launcher" });
      if (conn.lease === "active") postWelcome();
    };
    try {
      const { application } = runtime.activate(activationPorts(runtime));
      ensureFactsSubscribed(runtime, application);
      ensureAuthSubscribed(runtime);
      deps.ports.diagnostics.record(runtime.projectId, { kind: "lifecycle", outcome: "launching" });
      const outcome = await application.service.startConversation(entry, { cwdDir: runtime.canonicalDir });
      if (outcome.status === "started") {
        deps.ports.diagnostics.record(runtime.projectId, { kind: "lifecycle", outcome: "started", chatId: outcome.chatId });
        // view, focus and snapshot were set by the registered facts event
        recordLaunchOutcome(launch, { kind: "started", chatId: outcome.chatId });
        if (continuation !== undefined) applyContinueDraft(runtime, outcome.chatId, continuation);
      } else {
        const reason = outcome.status === "failed" ? told(outcome.error) : outcome.status;
        deps.ports.diagnostics.record(runtime.projectId, {
          kind: "error",
          outcome: outcome.status,
          detail: reason,
        });
        presentFailure(reason);
      }
    } catch (error) {
      // A launch failure is a failure notice, never a stopped conversation.
      deps.ports.diagnostics.record(runtime.projectId, { kind: "error", outcome: "launch-failed", detail: told(error) });
      presentFailure(told(error));
    } finally {
      runtime.endLaunch(entry.name);
      if (conn.launchingChatId === launch.chatId) conn.launchingChatId = undefined;
    }
  }

  /** The title of a chat, also after it is gone. */
  function titleOf(chatId: string): string | undefined {
    const surface = conn.context?.surface;
    return conn.rootsPresentation?.titleOf(chatId)
      ?? (surface?.kind === "chat" && surface.chatId === chatId ? surface.title : undefined);
  }

  function showStopped(chatId: string, clearedQueued: number, clearedNext: number): void {
    show({ kind: "stopped", chatId, title: titleOf(chatId) ?? chatId });
    conn.viewContext.displayStore.setDraft(chatId, "");
    postStopped(chatId, clearedQueued, clearedNext);
  }

  function applyStopOutcome(chatId: string, outcome: import("./projectTypes.js").StopOutcome): void {
    // A late stop continuation of a displaced closure is a
    // no-op; retained work was already captured by the stopping facts event.
    if (conn.lease !== "active") return;
    // A settled stop leaves the card's Stopping presentation.
    if (outcome.kind !== "decision" && outcome.kind !== "closing") {
      conn.rootsPresentation?.settleStopping(chatId);
      publishRoots();
    }
    switch (outcome.kind) {
      case "unknown-chat":
        log.warn("channel: stop for an unknown or already retired chat");
        conn.stopFlow = finishStop(conn.stopFlow, chatId);
        return;
      case "stale":
        // The confirmation the client just hid is no longer pending (another
        // tab chose Keep, or the decision was consumed). Say so explicitly so
        // the conversation's still-running state never goes unannounced.
        conn.stopFlow = finishStop(conn.stopFlow, chatId);
        send({ t: "stop/decision-expired", chatId });
        publishRoots();
        return;
      case "closing":
        log.warn("channel: stop ignored — retirement is already pending");
        return;
      case "decision":
        conn.stopFlow = stopNeedsConfirmation(conn.stopFlow, outcome.capture.chatId);
        send({ t: "stop/decision", chatId, status: outcome.status, consequences: stopConsequences(outcome.capture) });
        publishRoots();
        return;
      case "stopped": {
        // Only the tab still showing this root moves; a
        // newer selection (or another connection) is never overridden.
        const order = stopOrderOf(conn.stopFlow) ?? [];
        conn.stopFlow = finishStop(conn.stopFlow, chatId);
        if (conn.focusedChatId !== chatId) return;
        const stoppedLabel = titleOf(chatId);
        showStopped(chatId, outcome.clearedQueued, outcome.clearedNext ?? 0);
        const runtime = pendingRuntime();
        const application = runtime?.application();
        statusSinkFor(runtime?.projectId)?.clear(deliveryStatusKey(tabId, chatId));
        const stopSink = statusSinkFor(runtime?.projectId);
        const stopKey = stopStatusKey(tabId);
        // Failed work keeps the stopping tab on its
        // stopped surface instead of auto-presenting a successor.
        if (runtime !== undefined && runtime.failedWorkRows(chatId).length > 0) {
          postFailedWork(chatId);
          postWelcome();
          if (stopSink !== undefined) raiseStopStopped(stopSink, stopKey, outcome.clearedQueued, true, tabId, outcome.clearedNext ?? 0);
          return;
        }
        const successor = runtime !== undefined && application !== undefined
          ? presentSuccessor(chatId, order, runtime, application)
          : undefined;
        if (successor === undefined) {
          // The stopped conversation is terminal; offer the launcher again so
          // the browser session can start another one without a reload.
          postWelcome();
        }
        // The old one-line status: a clearance names its count; otherwise the
        // successor sentence names what the host showed in its place (4C).
        if (stopSink !== undefined) {
          if (outcome.clearedQueued > 0 || (outcome.clearedNext ?? 0) > 0) {
            raiseStopStopped(stopSink, stopKey, outcome.clearedQueued, false, tabId, outcome.clearedNext ?? 0);
          } else if (stoppedLabel !== undefined) {
            if (successor !== undefined) {
              raiseStopSuccessor(stopSink, stopKey, stoppedLabel, conn.rootsPresentation?.titleOf(successor) ?? "the chat", tabId);
            } else {
              raiseStopSuccessorLauncher(stopSink, stopKey, stoppedLabel, tabId);
            }
          }
        }
        return;
      }
      case "unconfirmed": {
        conn.stopFlow = finishStop(conn.stopFlow, chatId);
        // Truthful: the process may still be running; ownership stays tracked.
        send({ t: "stop/unconfirmed", chatId, reason: outcome.reason });
        // 4G: the same catalog sentence the VS Code panel raises on a failed
        // teardown, so the web app gains the "may still be running" message.
        const unconfirmedRuntime = pendingRuntime();
        const closeTitle = titleOf(chatId) ?? chatId;
        const closeSink = actingSinkFor(unconfirmedRuntime?.projectId);
        if (closeSink !== undefined) raiseStopCloseFailed(closeSink, chatId, closeTitle);
        // The chat can be gone although its process is not known to be: this
        // tab must not stay on it.
        if (conn.focusedChatId === chatId && unconfirmedRuntime?.application()?.registry.get(chatId) === undefined) {
          showStopped(chatId, 0, 0);
          postFailedWork(chatId);
          postWelcome();
        }
        publishRoots();
        return;
      }
    }
  }

  return { resumeSurface, restoreChild, startGranted, applyStopOutcome };
}
