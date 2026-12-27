// Q-10: the tab-context binding cluster out of attachView — how another tab's
// origin event reaches this connection, how the connection resolves its tab
// context on its first bind, and how it releases every project-scoped
// subscription on unbind. (`tabContext.ts` is the pure context store; this is the
// connection-side wiring.) The moved bodies are the pre-extraction text; only
// closure access became the destructured `ctx` below and `state.*`. The one
// closure `let` that moved is the byte-store subscription handle, now a field of
// `TabBindingState`. No module-scope mutable state.

import type { ServerFrame } from "../wire/standaloneFrames.js";
import type { ProjectRuntimes } from "./projects.js";
import type { ProjectMessageCenters } from "./messageCenters.js";
import type { ProjectTabOriginEvent } from "./projectEvents.js";
import type { AgentsSession } from "./agentsSession.js";
import type { FactsSubscriptionState } from "./factsSubscription.js";
import { teardownFactsSubscriptions } from "./factsSubscription.js";
import { releaseConnectionState } from "./connectionRelease.js";
import type { ChildPresentationState } from "./childPresentation.js";
import type { TabContext, TabOwner } from "./tabContext.js";
import type { ConnectionState } from "./connectionState.js";
import type { ConnectionAccess } from "./connectionAccess.js";
import { decideResume, type ResumeDecision } from "./tabResume.js";
import { createViewContext } from "../application/viewContext.js";
import { noticeFrame } from "../messages/noticeFrames.js";
import { raiseTabNotice } from "../messages/tabMessages.js";
import { raiseTabStatus, tabStatusKey } from "../messages/deliveryMessages.js";
import type { HostMessage } from "../wire/protocol.js";

/** The connection's byte-store subscription handle for its bound context. */
import type { Log } from "../util/log.js";
export type TabBindingState = {
  bytesSubscription: (() => void) | undefined;
};

export function createTabBindingState(): TabBindingState {
  return { bytesSubscription: undefined };
}

export type TabBindingCtx = {
  /** The facts this connection shares with its handler modules (N-2). */
  readonly conn: ConnectionState;
  readonly deps: {
    readonly projects: ProjectRuntimes;
    readonly messages?: ProjectMessageCenters;
  };
  readonly tabId: string;
  readonly owner: TabOwner;
  readonly factsState: FactsSubscriptionState;
  readonly childState: ChildPresentationState;
  readonly agentsSession: AgentsSession;
  readonly loadOverlays: Map<string, string>;
  readonly seenOpenInFlight: Set<string>;
  readonly authSubscriptions: Map<string, () => void>;
  post(message: HostMessage): void;
  send(message: ServerFrame): void;
  log: Log;
  postAttachments(chatId: string): void;
  attachFacts(projectId: string): void;
  publishRoots(): void;
  formKeyOf(chatId: string, childId: string | undefined, interactionId: string): string;
} & Pick<ConnectionAccess, "statusSinkFor">;

export function createTabBinding(ctx: TabBindingCtx, state: TabBindingState) {
  const {
    conn, deps, tabId, owner, factsState, childState, agentsSession, loadOverlays, seenOpenInFlight,
    authSubscriptions, post, send, log, statusSinkFor, postAttachments, attachFacts, publishRoots, formKeyOf,
  } = ctx;

  function releaseBytesSubscription(): void {
    state.bytesSubscription?.();
    state.bytesSubscription = undefined;
  }

  /** Another connection created, renamed, answered or stopped a shared root.
   * Only the kind, the chatId and the shared title cross — never a draft,
   * partial value, payload, path or session id. No attribution or no title →
   * silence. The acting tab raises the one project-scoped notice; the center's
   * origin rule keeps it off that tab and every other tab renders it. */
  function onTabOrigin(event: ProjectTabOriginEvent): void {
    if (event.originTabId === tabId) {
      // One raiser: the acting tab's own copy of the event mints the notice for
      // the rest of the project.
      const center = deps.messages?.forProject(event.projectId);
      const title = conn.rootsPresentation?.titleOf(event.chatId);
      if (center !== undefined && title !== undefined) {
        raiseTabNotice(center, event.projectId, {
          kind: event.kind,
          chatId: event.chatId,
          originTabId: event.originTabId,
          title,
        });
      }
      return;
    }
    // Another tab settled a request this
    // connection still displays. The settled audit arrives through the
    // interactions push; the notice itself travels through the project's center.
    if (event.kind === "answered") {
      // This tab held typed values for the answered form. Told
      // once in the row-local sink, whatever this tab is showing.
      const form = event.form;
      if (form !== undefined && childState.vanishedForms.delete(formKeyOf(event.chatId, form.childId, form.interactionId))) {
        send(noticeFrame("child.partial-invalidated", undefined, {
          chatId: event.chatId,
          ...(form.childId !== undefined ? { childId: form.childId } : {}),
          tone: "warning",
        }));
      }
      return;
    }
    // Another tab stopped a root: the notice is its only remainder.
    if (event.kind === "stopped") return;
    if (event.kind !== "created" && event.kind !== "renamed") return;
    if (conn.rootsPresentation?.titleOf(event.chatId) === undefined) return;
    // The notice explains a shared fact change; this tab's own card list shows
    // the new fact without ever changing the presented surface.
    attachFacts(event.projectId);
    publishRoots();
  }

  /** One explicit open of a listed session. The
   * authority chain already matched the exact (agentName, cwd, sessionId) to a
   * current row; the reopen method comes only from the persisted capability
   * record. The opening tab presents the chat at registration, mirrors the
   * load overlay, and every outcome ends visibly. */
  /**
   * Resolve this connection's tab context on its first bind.
   * `decideResume` is the only authority — a presented token resumes exactly
   * when the store says so; every other outcome mints a distinct fresh context
   * and reports why. The reply is one frame per bind.
   */
  function resolveTabContext(projectId: string): { resumed: boolean } | undefined {
    const runtime = deps.projects.get(projectId);
    if (runtime === undefined) return undefined;
    const store = runtime.tabContexts();
    const token = conn.pendingResumeToken;
    let decision: ResumeDecision | undefined = token === undefined
      ? undefined
      : decideResume(store.resumeInputs(token, projectId));
    const existing = decision?.kind === "resume" && token !== undefined ? store.get(token) : undefined;
    // Inputs and record are read in one synchronous step; a missing record
    // means the token was never usable, so the reply is a fresh one.
    if (existing === undefined && decision?.kind === "resume") decision = { kind: "fresh", reason: "unknown" };
    // A beacon-backed resume of a context that still has a live
    // owner displaces that connection. A fresh context (duplicate/unknown/
    // evicted) has no owner and therefore never supersedes anyone.
    let tab: TabContext;
    if (existing === undefined) {
      // Mint owns the new context before the cap runs, so the cap can
      // never evict the context this connection is about to use.
      tab = store.mint(owner);
    } else {
      tab = existing;
      tab.owner?.notifySuperseded();
      if (store.attach(tab.token, owner) === undefined) {
        log.warn("channel: tab context vanished before attach");
        return undefined;
      }
    }
    conn.context = tab;
    // A host-driven state change on THIS context's
    // chips re-projects the presented chat; no client command is involved.
    releaseBytesSubscription();
    state.bytesSubscription = runtime.bytes().onChange(change => {
      if (conn.lease !== "active" || conn.context === undefined) return;
      if (change.tabId !== conn.context.token) return;
      if (conn.view !== "show-chat" || conn.focusedChatId !== change.chatId) return;
      postAttachments(change.chatId);
    });
    conn.viewContext = tab.viewContext;
    conn.seenChats = tab.seenChats;
    conn.retainedStop = tab.retainedStop;
    // The store's decision is the whole authority — a live owner
    // without a beacon is "duplicate", a foreign/unknown token is "unknown" and
    // a released context is "evicted"; only an explicit resume keeps the token.
    const reason = decision?.kind === "fresh" ? decision.reason : undefined;
    // An LRU-evicted context returns fresh and says so once (4C). The publish
    // may precede the subscription; the bind's snapshot carries it either way.
    if (reason === "evicted") {
      const sink = statusSinkFor(projectId);
      if (sink !== undefined) raiseTabStatus(sink, tabStatusKey(tabId), "tab.evicted", tabId);
    }
    send({
      t: "tab/resume",
      status: decision?.kind === "resume" ? "resumed" : "fresh",
      token: tab.token,
      ...(reason === undefined ? {} : { reason }),
    });
    return { resumed: decision?.kind === "resume" };
  }

  /** Release every project-scoped subscription of a connection that
   * holds no conversation. Nothing presented is lost; the chat binding rule
   * (one connection, one project, immovable while it holds a chat) is intact. */
  function unbindProject(): void {
    factsState.projectSubscription?.();
    factsState.projectSubscription = undefined;
    // The old project's host-owned messages leave the bar with the binding.
    if (conn.boundProjectId !== undefined && deps.messages !== undefined) post({ t: "messages", list: [] });
    // A connection that follows a new selection releases
    // every discovery operation it held; the new bind starts collapsed.
    // This connection's overlay claims die with its binding; the opens
    // themselves belong to the runtime.
    void releaseConnectionState({ agentsSession, loadOverlays, seenOpenInFlight });
    teardownFactsSubscriptions(factsState, authSubscriptions, releaseBytesSubscription, { titleFirst: true, skipProject: true });
    conn.rootsPresentation = undefined;
    // A connection that follows a new selection releases
    // its old context's lease; the next bind resolves one for the new project.
    if (conn.context !== undefined) {
      deps.projects.get(conn.context.projectId)?.tabContexts().detach(conn.context.token, owner);
      conn.context = undefined;
    }
    conn.viewContext = createViewContext();
    conn.seenChats = new Set<string>();
    conn.retainedStop = new Map<string, string>();
    // The counter stays connection-monotonic. The browser drops any
    // snapshot whose overviewRev is below the last one it applied, so a reset
    // would hide the newly bound project's roots behind the previous one's.
    conn.receivesProjectBroadcasts = false;
    conn.boundProjectId = undefined;
  }

  return { onTabOrigin, resolveTabContext, unbindProject, releaseBytesSubscription };
}
