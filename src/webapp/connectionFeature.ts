// The browser half of the connection: which controls are inert while the
// shared client core (`src/client/connection.ts`) is not live, and which
// browser features settle when a socket closes.

import { createConnection, type Connection, type ConnectionCtx } from "../client/connection.js";
import type { ConnectionState as ReconnectState } from "../client/reconnect.js";
import { CAPTURED_CONTROL_SELECTORS } from "../client/capturedOffline.js";
import { createConnectionGating, REJECTED_RESTORE_CONTROL_SELECTOR } from "./connectionGating.js";
import type { ConfigurationFeature } from "./features/configurationFeature.js";
import type { DiagnosticsFeature } from "./features/diagnosticsFeature.js";
import type { DuplicateFeature } from "./features/duplicateFeature.js";
import type { FailedWorkFeature } from "./features/failedWorkFeature.js";
import type { AgentProjects } from "../client/agentProjects.js";
import type { ProjectFeed } from "../client/projectFeed.js";
import type { ShellController } from "./shell.js";

export type ConnectionFeatureCtx = Omit<ConnectionCtx, "onSocketClosed" | "onDisconnected"> & {
  readonly root: HTMLElement;
  readonly shell: Pick<ShellController, "regions" | "messages">;
  readonly duplicate: Pick<DuplicateFeature, "onDisconnected">;
  readonly failed: Pick<FailedWorkFeature, "onSocketClosed">;
  readonly projectFeed: Pick<ProjectFeed, "disconnected">;
  readonly agentProjects: Pick<AgentProjects, "disconnected">;
  readonly diagnostics: Pick<DiagnosticsFeature, "failReportInFlight" | "onConnectionReady">;
  readonly configuration: Pick<ConfigurationFeature, "onDisconnected">;
};
export type ConnectionFeature = Connection & {
  refreshQueueGating(): void;
  applyConnectionGating(state: ReconnectState): void;
  dispose(): void;
};

export function createConnectionFeature(ctx: ConnectionFeatureCtx): ConnectionFeature {
  const { root, shell, duplicate, failed, diagnostics } = ctx;

  // --- Read-only connection gating -----------------
  // Every control that emits a host command; local-only surfaces (drawers, rail
  // resize, search input typing, jump-to-latest, scrolling, selection) stay out.
  const GATED_CONTROL_SELECTOR = [
    "[data-role='composer-btn']",
    "[data-role='composer-attach']",
    "[data-role='composer-later']",
    "[data-role='interaction-slot'] button",
    "[data-role='interaction-slot'] [role='button']",
    "[data-role='interaction-slot'] input[type='submit']",
    // The pending permission/elicitation cards are placed in the question
    // timeline, not the interaction slot: both containers are gate-listed.
    ".permission-card button",
    // The label too: a click on its text switches the box.
    ".auto-approve",
    ".auto-approve input",
    ".auto-continue-choice",
    ".auto-continue input",
    "[data-role='saved-prompt-save']",
    ".saved-prompt-remove",
    ".elicitation-card button",
    ".consent .btn-row button",
    "[data-role='auth-card'] > button",
    "#stop-chat",
    "#stop-decision button",
    "#stopped-work button",
    "#new-conversation",
    "#running-new",
    "[data-role='chat-empty-start']",
    "#duplicate-tab",
    "#attention",
    ".overview-next-input",
    ".card-menu",
    ".card-menu-item",
    ".card:not(.other-card) .card-main", // the others have their own state
    ".child-row:not([data-other-child-id]) .child-row-main",
    ".agent-group-open .agent-group-new",
    ".overview-start",
    ".search-result",
    "#pending-requests .pending-request-open",
    // Restore is inert while the connection is not live.
    REJECTED_RESTORE_CONTROL_SELECTOR,
    // The enabled Copy and Review diff controls are command controls too.
    ...CAPTURED_CONTROL_SELECTORS,
    "#launcher-start",
    "#select-project",
    "[data-role='settings-value']",
    "[data-role='settings-row-reset']",
    "[data-role='settings-undo']",
    ".configuration-row button",
    "#configuration-form button",
    "#configuration-removal button",
    ".open-recent",
    ".open-in-new-tab",
    ".forget-project",
  ].join(", ");

  const connectionGating = createConnectionGating({
    root,
    controls: () => Array.from(root.querySelectorAll<HTMLElement>(GATED_CONTROL_SELECTOR)),
    composerInput: () => shell.regions.chatMount.querySelector<HTMLElement>("[data-role='composer-input']"),
  });

  const client = createConnection({
    ...ctx,
    onSocketClosed: () => {
      // A close can land after the click disabled the control but before
      // the report frame arrives; release that in-flight state explicitly.
      diagnostics.failReportInFlight();
      // Release the pending activation and remember the
      // recoveries still in flight for the resumed tail.
      failed.onSocketClosed();
      ctx.projectFeed.disconnected();
      ctx.agentProjects.disconnected();
      ctx.configuration.onDisconnected();
    },
    // A disconnect settles the Duplicate busy state silently; the
    // inherited disconnected copy is the status.
    onDisconnected: () => duplicate.onDisconnected(),
  });

  let lastConnectionState: ReconnectState | undefined;

  /** The shared queue's Remove/Clear are inert while the
   * connection is not live; the rows and labels stay visible and focusable. */
  function refreshQueueGating(): void {
    const live = client.connectionIsLive();
    const controls = Array.from(shell.regions.chatMount.querySelectorAll<HTMLElement>(
      "[data-role='queue-preview'] .queue-remove, [data-role='queue-preview'] .queue-clear, [data-role='queue-preview'] .queue-resume, [data-role='queue-preview'] .queue-discard, [data-role='queue-preview'] .queue-action, [data-role='queue-preview'] .queue-show",
    ));
    for (const control of controls) {
      if (live) control.removeAttribute("aria-disabled");
      else control.setAttribute("aria-disabled", "true");
    }
  }

  return {
    ...client,
    refreshQueueGating,
    applyConnectionGating: state => {
      connectionGating.apply(state);
      // The host accepts commands once the connection has installed its base;
      // an open diagnostics drawer re-reads its sections on that transition.
      if (state === "live" && lastConnectionState !== "live") ctx.diagnostics.onConnectionReady();
      lastConnectionState = state;
    },
    dispose: () => connectionGating.dispose(),
  };
}
