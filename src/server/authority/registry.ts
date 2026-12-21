// N-3: the authorizer table. Every authority command has exactly one
// authorizer, grouped by family file; a command added to AuthorizedCommand
// without an authorizer here fails to compile. The prologue in
// validateCommandAuthority runs first, then the command's authorizer returns
// the complete verdict.
import { AGENTS_AUTHORIZERS } from "./agents.js";
import { CHAT_SURFACE_AUTHORIZERS } from "./chatSurface.js";
import { CONNECTION_AUTHORIZERS } from "./connection.js";
import { DIAGNOSTICS_AUTHORIZERS } from "./diagnostics.js";
import { MANAGEMENT_AUTHORIZERS } from "./management.js";
import { OVERVIEW_AUTHORIZERS } from "./overview.js";
import { PANEL_INTENT_AUTHORIZERS } from "./panelIntent.js";
import type { AuthorizerTable } from "./shared.js";
import { WORK_RECOVERY_AUTHORIZERS } from "./workRecovery.js";

export const AUTHORIZERS: AuthorizerTable = {
  ...PANEL_INTENT_AUTHORIZERS,
  ...CHAT_SURFACE_AUTHORIZERS,
  ...WORK_RECOVERY_AUTHORIZERS,
  ...CONNECTION_AUTHORIZERS,
  ...MANAGEMENT_AUTHORIZERS,
  ...DIAGNOSTICS_AUTHORIZERS,
  ...OVERVIEW_AUTHORIZERS,
  ...AGENTS_AUTHORIZERS,
};
