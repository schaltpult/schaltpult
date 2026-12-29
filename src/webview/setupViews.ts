// Q-8: the setup views (welcome launcher, consent card, add/edit agent form)
// out of chatMount.ts, composed from their per-surface modules.

import type { EmitCommand } from "../wire/clientCommands.js";
import type { HostMessage } from "../wire/protocol.js";
import type { InteractionCapabilities } from "./capabilities.js";
import type { ChatShell } from "./chatShell.js";
import type { ChatViewState } from "./chatViewState.js";
import { createWelcomeView } from "./welcomeView.js";
import { createConsentView } from "./consentView.js";
import { createAgentFormView } from "./agentFormView.js";

/** What the setup views read from the mount. */
export type SetupViewsCtx = {
  viewState: ChatViewState;
  capabilities: InteractionCapabilities;
  chatShell: ChatShell;
  byId(id: string): HTMLElement | null;
  readonly emit: EmitCommand;
  /** The teardown the welcome launcher and the add form open with. */
  teardownChatSurface(): void;
};

export type SetupViews = {
  renderWelcome(
    catalog: { name: string; displayName: string }[],
    recentAgent?: string | null,
    prefill?: { agentName: string | null; cwdDir: string | null; returnChatId: string | null },
  ): void;
  renderConsent(m: Extract<HostMessage, { t: "view" }> & { view: "consent" }): void;
  renderAddForm(m: Extract<HostMessage, { t: "view" }> & { view: "add-form" }): void;
};

export function createSetupViews(ctx: SetupViewsCtx): SetupViews {
  return {
    renderWelcome: createWelcomeView(ctx),
    renderConsent: createConsentView(ctx),
    renderAddForm: createAgentFormView(ctx),
  };
}
