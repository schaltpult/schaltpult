// Consent notices, durable consent flush/grant and child-cancel effects.

import { errorMessage } from "../../util/errorMessage.js";
import type { CatalogEntry } from "../../discovery/catalog.js";
import { sameLaunchIdentity, type ConsentStore } from "../../discovery/consent.js";
import { launchEntryOf } from "../launchAuthority.js";
import { noticeFrame, type NoticeFrame } from "../../messages/noticeFrames.js";
import type { CancelActivation } from "../../subagents/cancellation.js";

/** `consent/accept` when the shown launch identity changed since the card was displayed. */
export function consentIdentityChangedNotice(): NoticeFrame {
  return noticeFrame("consent.identity-changed");
}

/** `consent/accept` when the durable write of the grant failed. */
function consentNotSavedNotice(error: unknown): NoticeFrame {
  return noticeFrame("consent.not-saved", { reason: errorMessage(error) });
}

/** `child/cancel-work` refused by the aggregate (the work is no longer pending). */
export function childStaleActionNotice(chatId: string, childId: string): NoticeFrame {
  return noticeFrame("child.stale-action", undefined, { chatId, childId, tone: "warning" });
}

/** `child/cancel-work` whose cancel send failed. */
export function childCancelSendFailedNotice(chatId: string, childId: string): NoticeFrame {
  return noticeFrame("child.cancel-send-failed", undefined, { chatId, childId, tone: "error" });
}

type ConsentFlushOutcome =
  | { ok: true }
  | { ok: false; notice: NoticeFrame; error: unknown };

/** The durable-write gate before a consent launch: a failed flush refuses the
 * launch with the one `consent.not-saved` notice and withdraws the consent
 * that was just given (`granted`). The host logs and posts. */
export async function flushConsentDurably(
  consent: Pick<ConsentStore, "flush" | "revoke">,
  granted?: Pick<CatalogEntry, "name" | "agentDefinition">,
): Promise<ConsentFlushOutcome> {
  try {
    await consent.flush();
    return { ok: true };
  } catch (error) {
    if (granted !== undefined) {
      consent.revoke(granted.name, granted.agentDefinition);
      // A withdrawal that fails as well must not refuse the next consent.
      await consent.flush().catch(() => undefined);
    }
    return { ok: false, notice: consentNotSavedNotice(error), error };
  }
}

type ConsentGrantOutcome =
  | { kind: "granted"; entry: CatalogEntry }
  /** The agent is gone from the catalog or its launch identity changed since the card was shown. */
  | { kind: "identity-changed" };

/** `consent/accept`: consent is granted for an exact command vector, so the identity the user
 * saw must be the one granted. The shown definition is compared with the CURRENT catalog entry;
 * on a mismatch nothing is granted. The durable flush and the start that follow are the host's. */
export function grantShownConsent(
  catalog: readonly CatalogEntry[],
  consent: Pick<ConsentStore, "grant">,
  shown: { agentName: string; agentDefinition: CatalogEntry["agentDefinition"] },
): ConsentGrantOutcome {
  const current = launchEntryOf(catalog, shown.agentName);
  if (current === undefined || !sameLaunchIdentity(shown.agentName, shown.agentDefinition, current.agentDefinition)) {
    return { kind: "identity-changed" };
  }
  consent.grant(current.name, current.agentDefinition);
  return { kind: "granted", entry: current };
}

/** The one mapping from an authorized cancel activation to its
 * user-visible effect. A sent or already-pending activation shows nothing: the armed pending
 * flag rides the diffed `child-facts` patch, so a repeat activation can never manufacture a
 * second send. */
export function childCancelEffect(activation: CancelActivation): "none" | "stale-action" | "send-failed" {
  switch (activation.kind) {
    case "sent":
    case "already-pending":
      return "none";
    case "refused":
      return "stale-action";
    case "send-failed":
      return "send-failed";
  }
}
