// The browser half of the connection: which controls are inert while the
// shared client core (`src/client/connection.ts`) is not live, and which
// browser features settle when a socket closes.

import { createConnection, type Connection, type ConnectionCtx } from "../client/connection.js";
import type { ConnectionState as ReconnectState } from "../client/reconnect.js";
import { CAPTURED_CONTROL_SELECTORS } from "../client/capturedOffline.js";
import { QUEUE_CONTROL_SELECTOR } from "../webview/composerQueue.js";
import { RENDERER_COMMAND_CONTROL_SELECTORS } from "../webview/commandControlSelectors.js";
import { createConnectionGating, REJECTED_RESTORE_CONTROL_SELECTOR } from "./connectionGating.js";
import type { ConfigurationFeature } from "./features/configurationFeature.js";
import type { DiagnosticsFeature } from "./features/diagnosticsFeature.js";
import type { DuplicateFeature } from "./features/duplicateFeature.js";
import type { FailedWorkFeature } from "./features/failedWorkFeature.js";
import type { AgentProjects } from "../client/agentProjects.js";
import type { ProjectFeed } from "../client/projectFeed.js";
import type { ShellController } from "./shell.js";

type ConnectionFeatureCtx = Omit<ConnectionCtx, "onSocketClosed" | "onDisconnected"> & {
  readonly root: HTMLElement;
  readonly shell: Pick<ShellController, "regions" | "messages">;
  readonly duplicate: Pick<DuplicateFeature, "onDisconnected">;
  readonly failed: Pick<FailedWorkFeature, "onSocketClosed">;
  readonly projectFeed: Pick<ProjectFeed, "disconnected">;
  readonly agentProjects: Pick<AgentProjects, "disconnected">;
  readonly diagnostics: Pick<DiagnosticsFeature, "failReportInFlight" | "onConnectionReady">;
  readonly configuration: Pick<ConfigurationFeature, "onDisconnected">;
};
type ConnectionFeature = Connection & {
  applyConnectionGating(state: ReconnectState): void;
  dispose(): void;
};

export function createConnectionFeature(ctx: ConnectionFeatureCtx): ConnectionFeature {
  const { root, shell, duplicate, failed, diagnostics } = ctx;

  // --- Read-only connection gating -----------------
  // Every control that emits a host command; local-only surfaces (drawers, rail
  // resize, search input typing, jump-to-latest, scrolling, selection) stay out.
  const GATED_CONTROL_SELECTOR = [
    ...RENDERER_COMMAND_CONTROL_SELECTORS,
    QUEUE_CONTROL_SELECTOR,
    "#stop-chat",
    "#stop-decision button",
    "#stopped-work button",
    "#new-conversation",
    "#running-new",
    "[data-role='chat-empty-start']",
    "#duplicate-tab",
    "#attention",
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

  return {
    ...client,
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
