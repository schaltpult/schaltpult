// Recovery notices, restart ports and restart arming.

import { errorMessage } from "../../util/errorMessage.js";
import type { CatalogEntry } from "../../discovery/catalog.js";
import type { ConsentStore } from "../../discovery/consent.js";
import type { RestartOutcome } from "../../host/conversationRecovery.js";
import { noticeFrame, type NoticeFrame } from "../../messages/noticeFrames.js";
import { missingAgentDefinitionReason } from "../../messages/missingAgentDefinition.js";
import type { ReconnectConsentOutcome } from "../chatService.js";
import type { ReplacementSessionOutcome } from "./launch.js";
import { reconnectRefusalOf, type ReconnectRefusal } from "../launchAuthority.js";

// ---------------------------------------------------------------------------
// Recovery notices (the frame carries no chatId; the host addresses it)
// ---------------------------------------------------------------------------

/** A completed open or retry may present its chat only while that chat's root
 * view is current or nothing is selected — a newer user selection wins. */
export function mayPresentCompletedChat(
  selectedChatId: string | undefined,
  chatId: string,
  selectedChildId?: string,
): boolean {
  return selectedChatId === undefined || (selectedChatId === chatId && selectedChildId === undefined);
}

/** `recovery/retry` failure: the reason is the error's own message. */
export function retryFailedNotice(error: unknown): NoticeFrame {
  return noticeFrame("recovery.retry-failed", { reason: errorMessage(error) }, { tone: "error" });
}

/** `recovery/new-session-confirm` outcome: undefined for a started replacement. */
export function replacementOutcomeNotice(
  outcome: ReplacementSessionOutcome,
  agentName: string,
): NoticeFrame | undefined {
  switch (outcome.kind) {
    case "started":
      return undefined;
    case "failed":
      return noticeFrame("recovery.new-session-failed", { reason: errorMessage(outcome.error) }, { tone: "error" });
    case "consent-required":
      return noticeFrame("recovery.new-session-failed", { reason: `launch consent is required for "${agentName}"` }, { tone: "error" });
    case "unknown-agent":
      return noticeFrame("recovery.new-session-failed", { reason: missingAgentDefinitionReason(agentName) }, { tone: "error" });
    case "not-started":
      return noticeFrame("recovery.new-session-failed", { reason: "the launch changed before it could start" }, { tone: "error" });
  }
}

/** `recovery/restart-confirm` stale warning; suppressed when the restart port already
 * reported a refusal for the same activation. */
export function restartConfirmNotice(
  outcome: RestartOutcome,
  refusalAlreadyPosted: boolean,
): NoticeFrame | undefined {
  if (outcome !== "stale" || refusalAlreadyPosted) return undefined;
  return noticeFrame("recovery.restart-stale", undefined, { tone: "warning" });
}

/** `recovery/restart-failed`: a failed restart-port reconnect, shown once with the reason. */
function restartFailedNotice(error: unknown, chatId: string): NoticeFrame {
  return noticeFrame("recovery.restart-failed", { reason: errorMessage(error) }, { chatId, tone: "error" });
}

/** Run one restart port's reconnect. A failure is posted once through
 * `onFailure`, then rethrown so confirmRestart maps it to "stale" and the
 * confirm handler suppresses the duplicate stale warning. */
export async function runRestartPort(
  chatId: string,
  reconnect: () => Promise<void>,
  onFailure: (notice: NoticeFrame) => void,
): Promise<void> {
  try {
    await reconnect();
  } catch (error) {
    onFailure(restartFailedNotice(error, chatId));
    throw error;
  }
}

/** `chat/reconnect` failure: one visible notice on the same chat. */
export function reconnectFailedNotice(
  outcome: ReconnectConsentOutcome,
  chatId: string,
): NoticeFrame | undefined {
  if (outcome.status !== "failed") return undefined;
  return noticeFrame("recovery.reconnect-failed", { reason: errorMessage(outcome.error) }, { chatId, tone: "error" });
}

/** `recovery/new-session-confirm` on a confirmation the host no longer holds. */
export function newSessionStaleNotice(chatId: string): NoticeFrame {
  return noticeFrame("recovery.new-session-stale", undefined, { chatId, tone: "warning" });
}

/** `recovery/restart-request` (and `overview/restart-request`) under launch authority. */
export function restartRefusedNotice(refusal: LaunchRefusal, chatId: string): NoticeFrame {
  return noticeFrame("recovery.restart-refused", { reason: refusal.message }, { chatId, tone: "error" });
}

// ---------------------------------------------------------------------------
// Restart arming, consent grant, child cancel
// ---------------------------------------------------------------------------

/** The restart pre-check keeps only the reason and sentence; the consent entry
 * stays the reconnect path's own detail. */
type LaunchRefusal = Pick<ReconnectRefusal, "reason" | "message">;

/** `recovery/restart-request` (and `overview/restart-request`): a read-only pre-check of the
 * launch authority a reconnect would consult, so a restart that is certain to be refused at
 * confirm time is refused when it is armed: the agent definition must still be in the effective
 * catalog and consented. The confirm-time reconnect stays authoritative. `authority` is
 * undefined when the host has no live project/application for the chat. */
export function launchRefusal(
  chatId: string,
  entry: { agentName: string } | undefined,
  authority: { catalog: readonly CatalogEntry[]; consent: Pick<ConsentStore, "has"> } | undefined,
): LaunchRefusal | undefined {
  const refusal = authority === undefined || entry === undefined
    ? reconnectRefusalOf(chatId, undefined)
    : reconnectRefusalOf(chatId, entry.agentName, authority.catalog, authority.consent);
  return refusal === undefined ? undefined : { reason: refusal.reason, message: refusal.message };
}

/** `recovery/restart-request` and `overview/restart-request` arming: the shared launch-authority
 * pre-check, one refusal notice on failure, else the restart lease is requested. Returns whether
 * the lease was armed (the host resets its own refusal-posted flag around this call). */
export function armRestartGuarded(
  chatId: string,
  entry: { agentName: string } | undefined,
  authority: { catalog: readonly CatalogEntry[]; consent: Pick<ConsentStore, "has"> } | undefined,
  ports: {
    postRefusal(refusal: LaunchRefusal): void;
    requestRestart(chatId: string): "armed" | "ineligible";
  },
): boolean {
  const refusal = launchRefusal(chatId, entry, authority);
  if (refusal !== undefined) {
    ports.postRefusal(refusal);
    return false;
  }
  return ports.requestRestart(chatId) === "armed";
}
