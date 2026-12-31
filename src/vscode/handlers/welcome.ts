// The welcome family out of createPanel's INTENT_HANDLERS: the launcher and agent-card
// `welcome/*` intents plus the `consent/*` decision that the launcher's pending start
// rides through. The moved bodies are the pre-extraction text; only closure access
// became `ctx.*`. The launcher/consent slots live in `ctx.launch`, a record owned by
// createPanel and shared by reference.

import { consentIdentityChangedNotice, flushConsentDurably, grantShownConsent } from "../../application/chatCommands.js";
import { panelLogLine } from "../panelLog.js";
import type { SessionRef } from "../../application/chatService.js";
import { errorSummary } from "../../messages/boundary.js";
import { WELCOME_COMMANDS } from "./families.js";
import type { FamilyHandlers } from "./types.js";
import type { ConsentContinuation, ContinueContinuation, LaunchState, PanelHost } from "../panelTypes.js";
import { entryFor, type CatalogEntry } from "../../discovery/catalog.js";
import type { createAgentManagementController } from "../agentManagementController.js";


export type WelcomeHandlerCtx = Pick<
  PanelHost,
  "deps" | "flow" | "applyFlow" | "post" | "ui" | "focusChat" | "showWelcome" | "refreshWelcome"
> & {
  readonly launch: LaunchState;
  readonly mgmt: ReturnType<typeof createAgentManagementController>;
  beginChat(entry: CatalogEntry, cwdDir?: string): Promise<void>;
  startChat(entry: CatalogEntry, cwdDir?: string, continuation?: ContinueContinuation): Promise<void>;
  reopenSession(ref: SessionRef): Promise<void>;
  showAddForm(): void;
};

export function createWelcomeHandlers(ctx: WelcomeHandlerCtx): FamilyHandlers<typeof WELCOME_COMMANDS> {
  /** Restore the covered chat when it still exists, else the welcome view. */
  function restoreCovered(coveredChatId: string): void {
    if (coveredChatId !== "" && ctx.deps.registry.get(coveredChatId) !== undefined) {
      ctx.focusChat(coveredChatId);
      return;
    }
    ctx.showWelcome();
  }

  function refuseConsent(continuation: ConsentContinuation, coveredChatId: string): void {
    if (continuation.kind === "reconnect") {
      continuation.answer(false);
      restoreCovered(continuation.coveredChatId);
      return;
    }
    restoreCovered(coveredChatId);
  }

  return {
      "welcome/click": async (intent) => {
        const entry = entryFor(ctx.deps.catalog(), intent.name);
        if (!entry) return; // unknown agent definition — checked against host catalog
        // The launcher's selected directory (explicit intent cwd or
        // the open launcher's prefill) rides the start; consent keeps it.
        const cwdDir = intent.cwdDir ?? ctx.launch.launcher?.cwdDir ?? undefined;
        await ctx.beginChat(entry, cwdDir ?? undefined);
        return;
      },
      "welcome/change-folder": async () => {
        // Re-pick the launcher's directory through the native picker.
        if (ctx.launch.launcher === undefined || ctx.deps.pickFolder === undefined) {
          ctx.deps.log.warn("panel: change-folder ignored (no launcher/picker)");
          return;
        }
        const dir = await ctx.deps.pickFolder();
        if (dir !== undefined && ctx.launch.launcher !== undefined) {
          ctx.launch.launcher = { ...ctx.launch.launcher, cwdDir: dir };
          ctx.refreshWelcome();
        }
        return;
      },
      "welcome/launcher-cancel": () => {
        // Return to the previous displayed conversation — a cancel
        // before registration created nothing (no card, no process).
        const back = ctx.launch.launcher?.returnChatId ?? null;
        ctx.launch.launcher = undefined;
        if (back !== null && ctx.deps.registry.get(back)) ctx.focusChat(back);
        else ctx.refreshWelcome();
        return;
      },
      "consent/accept": async () => {
        const entry = ctx.launch.pendingEntry;
        const continuation = ctx.launch.pendingContinuation;
        ctx.launch.pendingEntry = undefined;
        ctx.launch.pendingContinuation = undefined;
        if (!entry || continuation === undefined) {
          ctx.showWelcome();
          return;
        }
        const pendingFlow = ctx.flow().flow;
        const coveredChatId = pendingFlow.t === "consent" ? pendingFlow.coveredChatId : "";
        // Consume the decision synchronously and neutralize the view so a
        // duplicate/late accept cannot validate again while the start is in flight.
        ctx.applyFlow({ t: "welcome" });
        // The grant compares the identity shown on the card with the CURRENT catalog
        // entry (shared with the server); a changed definition withdraws it.
        const granted = grantShownConsent(ctx.deps.catalog(), ctx.deps.consent, { agentName: entry.name, agentDefinition: entry.agentDefinition });
        if (granted.kind === "identity-changed") {
          ctx.deps.log.warn(panelLogLine.consentIdentityChanged());
          ctx.post(consentIdentityChangedNotice());
          refuseConsent(continuation, coveredChatId);
          return;
        }
        // Never start on a claimed-but-unwritten grant: a failed flush refuses the launch.
        const flushed = await flushConsentDurably(ctx.deps.consent, granted.entry);
        if (!flushed.ok) {
          ctx.deps.log.error(panelLogLine.consentNotSaved(errorSummary(flushed.error)));
          ctx.post(flushed.notice);
          refuseConsent(continuation, coveredChatId);
          return;
        }
        switch (continuation.kind) {
          case "start":
            await ctx.startChat(granted.entry, continuation.cwdDir);
            return;
          case "reopen":
            await ctx.reopenSession(continuation.ref);
            return;
          case "reconnect":
            restoreCovered(continuation.coveredChatId);
            continuation.answer(true);
            return;
          case "continue":
            await ctx.startChat(granted.entry, continuation.cwdDir, continuation);
            return;
        }
        return;
      },
      "consent/decline": () => {
        // Decline cancels only the pending chat — nothing was spawned.
        // When the consent covered a still-open focused chat, restore
        // its view (snapshot replay, zero RPC) instead of stranding welcome.
        const continuation = ctx.launch.pendingContinuation;
        ctx.launch.pendingEntry = undefined;
        ctx.launch.pendingContinuation = undefined;
        if (continuation?.kind === "reconnect") continuation.answer(false);
        const dismissed = ctx.applyFlow({ t: "dismiss-cover" });
        const covered = dismissed ? ctx.ui().chatId : "";
        if (covered !== "" && ctx.deps.registry.get(covered)) {
          ctx.focusChat(covered);
        } else {
          ctx.showWelcome();
        }
        return;
      },
      "welcome/add-agent": () => {
        ctx.showAddForm();
        return;
      },
      "welcome/remove-confirm": async (intent) => {
        await ctx.mgmt.confirmRemoval(intent.agentName); // one consumed confirmation
        return;
      },
      "welcome/remove-cancel": (intent) => {
        ctx.mgmt.cancelRemoval(intent.agentName);
        return;
      },
  };
}
