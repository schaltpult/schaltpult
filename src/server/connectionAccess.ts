// The connection's access helpers, grouped so attachView's per-connection
// modules read them from one object. Each consumer lists the members it uses
// as its own Pick<ConnectionAccess, ...>; no consumer receives the whole object.

import { deliveryStatusKey, type StatusSink } from "../messages/deliveryMessages.js";
import { clearFieldFailures } from "../messages/optionFailures.js";
import { resolveMessageSink } from "./messageSinks.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { ViewChannelDeps } from "./channelDeps.js";
import type { ConnectionState, Shown } from "./connectionState.js";
import type { ProjectRuntime } from "./projectTypes.js";
import type { TabContext } from "./tabContext.js";
import type { Log } from "../util/log.js";
import { errorMessage } from "../util/errorMessage.js";

type ConnectionAccessCtx = {
  readonly conn: ConnectionState;
  readonly deps: Pick<ViewChannelDeps, "projects" | "messages">;
  readonly tabId: string;
  readonly log: Log;
};

export function createConnectionAccess(ctx: ConnectionAccessCtx) {
  const { conn, deps, tabId, log } = ctx;

  /** 7C3: the runtime of a project the command authority has just confirmed.
   * Dispatch runs synchronously after authorization, and the authority's own
   * `projectExists` fact reads the same registry, so absence here is an
   * invariant violation: fail loudly instead of dereferencing `undefined`. */
  function authorizedRuntime(projectId: string): ProjectRuntime {
    const runtime = deps.projects.get(projectId);
    if (runtime === undefined) throw new Error(`channel: authorized command for unknown project ${projectId}`);
    return runtime;
  }

  /** The displayed child of ONE root on this connection;
   * absent while the root is displayed or the connection presents another
   * chat. Scope is a host fact, never a client claim. */
  function displayedChildIdFor(chatId: string): string | undefined {
    return conn.view === "show-child" && conn.displayedChild?.chatId === chatId && conn.displayedChild.childId !== undefined
      ? conn.displayedChild.childId
      : undefined;
  }

  /** The project's center for a real project; a forged id never creates one. */
  function messageSinkOf(projectId: string): StatusSink | undefined {
    return statusSinkFor(projectId, { existing: true });
  }

  /** The saved viewport of the NAMED chat rides show-chat so
   * a switch-back restores this connection's reading position.
   * A child id reads that child's own entry. */
  function viewportExtras(chatId: string, childId?: string): { anchorItemId?: string; pinned?: boolean } {
    const viewport = conn.viewContext.viewportOf(chatId, childId);
    return viewport.kind === "present" ? { anchorItemId: viewport.anchorItemId, pinned: viewport.pinned } : {};
  }

  function setSurface(surface: TabContext["surface"]): void {
    if (conn.context !== undefined) conn.context.surface = surface;
  }

  /** The one transition of what this connection presents: the view, the
   * selection of the view context, and the surface a resume restores. */
  function show(next: Exclude<Shown, { kind: "consent" | "starting" }>): void {
    conn.shown = next;
    // The context of a displaced connection belongs to its successor.
    if (conn.lease !== "active") return;
    if (next.kind === "launcher" || next.kind === "stopped") {
      conn.viewContext.select({ kind: next.kind });
      // This tab saw the end, or was just told: a later resume restores the
      // stopped surface quietly instead of claiming it ended while away.
      setSurface(next.kind === "launcher" ? next : { ...next, seen: true });
      return;
    }
    const { chatId } = next;
    const child = next.kind === "child" ? { childId: next.childId } : {};
    const title = conn.rootsPresentation?.titleOf(chatId);
    conn.viewContext.select({ kind: "chat", chatId, ...child });
    conn.seenChats.add(chatId);
    setSurface({ kind: "chat", chatId, ...(title !== undefined ? { title } : {}), ...child });
  }

  /** A consent card or a start covers the view; the selection stays. The
   * surface of a card holds what an answer needs. */
  function cover(kind: "consent" | "starting", surface?: TabContext["surface"]): void {
    conn.shown = { kind, behind: conn.focusedChatId };
    if (surface !== undefined) setSurface(surface);
  }

  /** The chat a consent card covers; "" when the card covers none. */
  function coveredChatId(): string {
    return conn.shown.kind === "consent" ? conn.shown.behind : "";
  }

  /** The card is answered once, also while the answer is still at work. */
  function consumeConsent(): void {
    setSurface({ kind: "launcher" });
  }

  /** Fire-and-forget policy in one place. The dispatch guard only
   * covers synchronous throws; an unhandled rejection would terminate the
   * server under Node's default policy and drop every live chat. */
  function runSafely(label: string, work: Promise<unknown>): void {
    void work.catch(error => log.error(`channel: ${label} failed (${errorMessage(error)})`));
  }

  /** The delivery/stop status port of one bound project (4C); undefined in
   * hand-built channels that never raise a message. `existing` also rejects an
   * unopened project id. */
  function statusSinkFor(
    projectId: string | undefined,
    options?: { readonly existing?: boolean },
  ): StatusSink | undefined {
    return resolveMessageSink(deps.messages, deps.projects, projectId, options);
  }

  /** The same port narrowed to this connection: an upload rejection belongs to the acting tab. */
  function actingSinkFor(projectId: string | undefined): Pick<StatusSink, "raise" | "clear"> | undefined {
    const sink = statusSinkFor(projectId);
    if (sink === undefined) return undefined;
    return {
      raise: (code, scope, params, opts) => sink.raise(code, scope, params, { ...opts, targetTabId: tabId }),
      clear: key => sink.clear(key),
    };
  }

  /** The turn is visibly under way: the receipt line yields (4C), exactly where
   * the browser used to clear its own `Sending…`. */
  function clearDeliveryStatus(chatId: string): void {
    statusSinkFor(conn.boundProjectId)?.clear(deliveryStatusKey(tabId, chatId));
  }

  /** A presented view starts without the previous view's field failures (4B);
   * the center is cleared in place, never created just to clear nothing. */
  function clearPresentedFieldFailures(projectId: string, chatId: string): void {
    const center = deps.messages?.existing(projectId);
    if (center !== undefined) clearFieldFailures(center, chatId, tabId);
  }

  function pendingRuntime(): ProjectRuntime | undefined {
    return conn.boundProjectId !== undefined ? deps.projects.get(conn.boundProjectId) : undefined;
  }

  /** The bound runtime's live registry entry for a chat. */
  function entryOf(chatId: string): ChatRegistryEntry | undefined {
    return pendingRuntime()?.application()?.registry.get(chatId);
  }

  /** The project's center for a real project; a forged id never creates one. */
  function centerOf(projectId: string): MessageCenter | undefined {
    return deps.messages?.forProject(projectId);
  }

  return {
    authorizedRuntime, displayedChildIdFor, messageSinkOf, viewportExtras, show, cover, coveredChatId, consumeConsent, runSafely,
    statusSinkFor, actingSinkFor, clearDeliveryStatus, clearPresentedFieldFailures, pendingRuntime, entryOf,
    centerOf,
  };
}

export type ConnectionAccess = ReturnType<typeof createConnectionAccess>;
