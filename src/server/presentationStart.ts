// What every presentation on a connection begins with, whether it shows a chat, a
// resumed chat or a subagent: the refusals, the project binding, the
// subscriptions, the end of the previous deliveries and the shown value.

import type { ChatApplication } from "../application/chatApplication.js";
import type { Log } from "../util/log.js";
import type { ChildPresentationState } from "./childPresentation.js";
import type { ConnectionAccess } from "./connectionAccess.js";
import type { ConnectionState, OpDelivery, Shown } from "./connectionState.js";
import type { ProjectRuntime } from "./projectTypes.js";

export type PresentationStartCtx = {
  readonly conn: ConnectionState;
  readonly deliveries: Map<string, OpDelivery>;
  readonly childState: ChildPresentationState;
  readonly log: Log;
  bindProject(projectId: string): { resumed: boolean } | undefined;
  postMessagesSnapshot(): void;
  ensureFactsSubscribed(runtime: ProjectRuntime, application: ChatApplication): void;
  ensureAuthSubscribed(runtime: ProjectRuntime): void;
} & Pick<ConnectionAccess, "clearPresentedFieldFailures" | "show">;

export function createPresentationStart(ctx: PresentationStartCtx) {
  const { conn, deliveries, childState } = ctx;

  function disposeChildDelivery(): void {
    childState.childDelivery?.cancel();
    childState.childDelivery = undefined;
    childState.lastPostedChildFacts = undefined;
    childState.childRestoreInFlight = false;
    childState.lastChildRecovery = undefined;
  }

  /** False: refused, and nothing changed. `inPlace` replaces the content of a
   * view that stays, so its field failures stay too. */
  function beginPresentation(
    runtime: ProjectRuntime,
    application: ChatApplication,
    next: Extract<Shown, { kind: "chat" | "child" }>,
    options: { inPlace?: true } = {},
  ): boolean {
    // A displaced connection never presents or subscribes again; its in-flight
    // continuations must not touch the context its successor owns.
    if (conn.lease !== "active") return false;
    // The project binding is immovable: another project is refused.
    if (conn.boundProjectId !== undefined && conn.boundProjectId !== runtime.projectId) {
      ctx.log.warn("channel: presentation refused — the connection is bound to another project");
      return false;
    }
    const previousChatId = conn.focusedChatId;
    if (options.inPlace !== true) {
      ctx.clearPresentedFieldFailures(runtime.projectId, previousChatId);
      if (next.chatId !== previousChatId) ctx.clearPresentedFieldFailures(runtime.projectId, next.chatId);
    }
    const wasBound = conn.boundProjectId !== undefined;
    ctx.bindProject(runtime.projectId);
    if (wasBound && next.kind === "chat") ctx.postMessagesSnapshot();
    conn.receivesProjectBroadcasts = true;
    disposeChildDelivery();
    ctx.ensureFactsSubscribed(runtime, application);
    ctx.ensureAuthSubscribed(runtime);
    // Root ops pause while a subagent is shown; returning to the root installs
    // a fresh snapshot, so its unfinished state needs no second buffer.
    deliveries.delete(previousChatId);
    deliveries.delete(next.chatId);
    // What is shown is a host fact, so a refresh restores it.
    ctx.show(next);
    return true;
  }

  return { beginPresentation, disposeChildDelivery };
}

export type PresentationStart = ReturnType<typeof createPresentationStart>;
