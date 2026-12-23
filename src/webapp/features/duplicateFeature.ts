// 8F1: the Duplicate action out of main.ts. The moved bodies are the
// pre-split text; only module-scope reads became `ctx.*`. The clone-result
// frames keep their guards here, so main's socket chain stays one call site
// per frame. No module-scope mutable state.

import { SOCKET_OPEN, type ClientSocket } from "../../client/ports.js";
import { createDuplicateAction } from "../duplicateAction.js";
import type { StatusSink } from "../../messages/deliveryMessages.js";
import type { ShellController } from "../shell.js";
import { LOCAL_KEYS } from "../../client/localMessages.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
type State = "connecting" | "authorized" | "unauthorized" | "disconnected";

/** Reassigned shell state is read through functions so the call site sees the
 * live value. */
export type DuplicateFeatureCtx = {
  readonly shell: ShellController;
  
  readonly session: Pick<ViewSessionState, "selection">;socket(): ClientSocket | undefined;
  flushChatAnchor(): void;
  connectionState(): State;
  connectionIsLive(): boolean;
  /** The browser's own keyed messages (4C). */
  readonly localStatus: StatusSink;
};

export type DuplicateFeature = {
  mount(): void;
  syncAvailability(): void;
  refreshButtonState(): void;
  onTicket(ticket: unknown): void;
  onResult(outcome: unknown, reason: unknown): void;
  onExpired(): void;
  onDisconnected(): void;
};

export function createDuplicateFeature(ctx: DuplicateFeatureCtx): DuplicateFeature {
  const shell = ctx.shell;
  let duplicateAvailable = false;
  function applyDuplicateButtonState(busy: boolean): void {
    const control = shell.regions.duplicateTab;
    control.dataset.state = busy ? "busy" : "idle";
    control.setAttribute("aria-busy", busy ? "true" : "false");
    // A disabled attribute would drop focus in Chromium; aria-disabled only.
    // A non-live connection is inert too.
    control.setAttribute("aria-disabled", busy || !duplicateAvailable || !ctx.connectionIsLive() ? "true" : "false");
  }
  const duplicateAction = createDuplicateAction({
    openWindow: (url, target) => window.open(url, target),
    send: () => {
      // The pending viewport is part of the minted copy.
      ctx.flushChatAnchor();
      const ws = ctx.socket();
      const selection = ctx.session.selection;
      if (ws === undefined || ws.readyState !== SOCKET_OPEN || selection.kind !== "present") return false;
      ws.send(JSON.stringify({ command: "tab/duplicate", projectId: selection.projectId }));
      return true;
    },
    status: ctx.localStatus,
    statusKey: LOCAL_KEYS.duplicate,
    setBusy: busy => applyDuplicateButtonState(busy),
    origin: location.origin,
  });

  function syncDuplicateAvailability(): void {
    duplicateAvailable = ctx.connectionState() === "authorized" && ctx.session.selection.kind === "present";
    duplicateAction.setAvailable(duplicateAvailable);
    applyDuplicateButtonState(duplicateAction.busy());
  }

  function refreshButtonState(): void {
    applyDuplicateButtonState(duplicateAction.busy());
  }

  function onTicket(ticket: unknown): void {
    if (typeof ticket === "string" && ticket.length > 0) duplicateAction.onTicket(ticket);
  }

  function onResult(outcome: unknown, reason: unknown): void {
    duplicateAction.onResult(
      outcome === "cloned" ? "cloned" : "failed",
      typeof reason === "string" && reason.length > 0 ? reason : undefined,
    );
  }

  function onExpired(): void {
    duplicateAction.onExpired();
  }

  function onDisconnected(): void {
    duplicateAction.onDisconnected();
  }

  function mount(): void {
    shell.regions.duplicateTab.addEventListener("click", () => duplicateAction.activate());
  }

  return {
    mount,
    syncAvailability: syncDuplicateAvailability,
    refreshButtonState,
    onTicket,
    onResult,
    onExpired,
    onDisconnected,
  };
}
