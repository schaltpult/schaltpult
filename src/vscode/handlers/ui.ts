// The ui family: `ui/*` display-mode and composer-height mirrors, and the `agent-form/*` management steps.
// The moved bodies are the pre-extraction text; only closure access became `ctx.*`.

import type { ChatDisplayStore } from "../../wire/panelState.js";
import type { FamilyHandlers } from "./types.js";
import type { PanelDeps, PanelUiState } from "../panelTypes.js";
import type { createAgentManagementController } from "../agentManagementController.js";
import { UI_COMMANDS } from "./families.js";


export type UiHandlerCtx = {
  readonly deps: PanelDeps;
  readonly display: ChatDisplayStore;
  readonly mgmt: ReturnType<typeof createAgentManagementController>;
  postDisplayDefaults(): void;
  readonly uiState: PanelUiState;
};

export function createUiHandlers(ctx: UiHandlerCtx): FamilyHandlers<typeof UI_COMMANDS> {
  return {
      "ui/composer-height": (intent) => {
        // Mirror host-side (validated + clamped); no post back — the
        // renderer already applied the height locally.
        ctx.uiState.composerHeight = intent.px;
        ctx.uiState.composerHeightSet = true;
        return;
      },
      "ui/display-mode": (intent) => {
        // One slot of the user-level choice moves; the defaults frame re-seeds
        // every scope nobody cycled, and carries nothing per chat.
        ctx.deps.persistDisplayMode?.(intent.kind, intent.mode);
        ctx.postDisplayDefaults();
        return;
      },
      "agent-form/submit-argv": async (intent) => {
        await ctx.mgmt.submit(intent.values, false);
        return;
      },
      "agent-form/override-accept": async (intent) => {
        await ctx.mgmt.overrideAccept(intent.values); // consume-once (validated, belt-and-braces)
        return;
      },
      "agent-form/override-cancel": () => {
        ctx.mgmt.overrideCancel();
        return;
      },
      "agent-form/back": () => {
        ctx.mgmt.back();
        return;
      },
  };
}
