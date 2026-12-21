// The webview family: `webview/ready`, the renderer readiness ping.
// The moved bodies are the pre-extraction text; only closure access became `ctx.*`.

import type { FamilyHandlers } from "./types.js";
import type { HostMessage } from "../../wire/protocol.js";
import type { PanelFlowState } from "../../wire/panelState.js";
import type { PanelUiState } from "../panelTypes.js";
import { WEBVIEW_COMMANDS } from "./families.js";
import { revealTargetOf } from "../../wire/panelState.js";

export type WebviewHandlerCtx = {
  readonly flow: PanelFlowState;
  post(frame: HostMessage): void;
  replayCurrentView(): void;
  readonly uiState: PanelUiState;
};

export function createWebviewHandlers(ctx: WebviewHandlerCtx): FamilyHandlers<typeof WEBVIEW_COMMANDS> {
  return {
      "webview/ready": () => {
        // Readiness ping from a (re)loaded renderer: re-post the current view.
        // No payload fields are read — a forged ping cannot inject content.
        //
        // This is the REAL return-to-view path. With the default
        // (no `retainContextWhenHidden`) the hidden view's document is
        // deallocated, so a reveal posted on visibility is dropped; only after
        // this ping has replayed the current view does the fresh renderer have
        // a listener and a mounted transcript to scroll. Consume the one-shot
        // armed by the re-resolve/teardown, scoped to the CURRENT flow.
        ctx.replayCurrentView();
        if (ctx.uiState.revealPending) {
          ctx.uiState.revealPending = false;
          const target = revealTargetOf(ctx.flow.flow, true);
          if (target !== null) ctx.post({ t: "reveal", ...target });
        }
        return;
      },
  };
}
