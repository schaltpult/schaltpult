// The one catalog of user-visible message copy and classification.
// Pure: no DOM, no vscode. Every sentence here is the approved wording moved
// byte-for-byte from its former home; callers use `messageText(code, params)`
// or a named constant re-exported from their old module.
//
// Severity and lifetime follow the proposal (records are timeline rows, sticky
// messages are conditions, transient ones are events). They are not used for
// display yet.

import type { FilesRefusal } from "../files/contract.js";
import { refusalSentence } from "../files/refusalCopy.js";
import type { FilesRefusalRequest } from "../files/refusalCopy.js";
import type { Lifetime, MessageCode, Severity } from "./model.js";
import { missingAgentDefinitionSentence } from "./missingAgentDefinition.js";

/** The sign-in card's states (the `auth` frame's `state`); `none` shows no card. */
export type AuthCardState =
  | "waiting-pick"
  | "agent-running"
  | "terminal-waiting"
  | "manual-waiting"
  | "setup-failed"
  | "auth-failed"
  | "dismissed"
  | "none";
export type AuthCardFailure = "method-failed" | "establishment-failed";

/** Parameters per code; `undefined` means the sentence is fixed. */
export interface CatalogParams {
  "internal.unexpected": undefined;
  "child.stale-action": undefined;
  "child.target-refused": undefined;
  "child.cancel-send-failed": undefined;
  "child.partial-invalidated": undefined;
  "recovery.consequence-retry": undefined;
  "recovery.consequence-start-new": undefined;
  "recovery.confirm-new-session": { agent: string; cwd: string };
  "recovery.open-failed": { agent: string; cwd: string };
  "recovery.restore-failed": { agent: string; cwd: string };
  "recovery.unsupported": undefined;
  "recovery.gone": undefined;
  "restart.confirm": { agent: string; cwd: string };
  "auth.card": { state: AuthCardState; failure?: AuthCardFailure };
  "auth.signed-out": undefined;
  "auth.sign-out-failed": { reason: string };
  "child.recovery": { text: string };
  "tab.created": { title: string };
  "tab.renamed": { title: string };
  "tab.answered": { title: string };
  "tab.stopped": { title: string };
  "tab.superseded": undefined;
  "tab.evicted": undefined;
  "tab.stale": undefined;
  "tab.ended-while-away": undefined;
  "tab.ended-with-title": { title: string };
  "stop.refusal": undefined;
  "stop.max-tokens": undefined;
  "stop.max-turn-requests": undefined;
  "turn.stalled": { secondsSinceProgress: number; thresholdSeconds: number };
  "turn.cancelled": undefined;
  "connection.connecting": undefined;
  "connection.not-authorized": undefined;
  "connection.disconnected": undefined;
  "connection.reconnecting": undefined;
  "connection.unreachable": undefined;
  "clone.used": undefined;
  "clone.expired": undefined;
  "duplicate.opening": undefined;
  "duplicate.blocked": undefined;
  "duplicate.opened": undefined;
  "duplicate.retry": undefined;
  "duplicate.expired": undefined;
  "duplicate.failed": { reason: string };
  "chat.loading": undefined;
  "delivery.sending": undefined;
  "delivery.accepted": undefined;
  "delivery.not-accepted": undefined;
  "delivery.unconfirmed-acceptance": undefined;
  "delivery.uncertain": { count: number };
  "delivery.uncertain-not-restored": undefined;
  "delivery.uncertain-ran": undefined;
  "delivery.failed": { reason: string | undefined; restored: boolean };
  "restore.success": undefined;
  "restore.refused-draft": undefined;
  "restore.origin-gone": undefined;
  "restore.origin-ended": undefined;
  "send.whole-refusal": undefined;
  "attachment.uri-only": undefined;
  "attachment.restart-unavailable": undefined;
  "send.restart-unavailable": undefined;
  "attachment.snapshot-unavailable": undefined;
  "attachment.bytes-unavailable": undefined;
  "attachment.stop-bytes-unavailable": undefined;
  "stop.conversation-stopped": { cleared: number; hasFailed: boolean; clearedNext?: number };
  "stop.successor": { title: string; successor: string };
  "stop.successor-launcher": { title: string };
  "item.not-stoppable": undefined;
  "item.stop-not-accepted": undefined;
  "prompt.failed": { detail: string };
  "prompt.not-sent": { agent: string };
  "prompt.uncertain": { agent: string };
  "stop.unknown": { reason: string };
  "agent.crashed": undefined;
  "agent.notice": { agent: string; title: string };
  "agent.v1-fallback": undefined;
  "agent.auth-required": { agent: string };
  "agent.session-gone": { agent: string };
  "agent.cancelled": undefined;
  "agent.rejected-request": { agent: string };
  "agent.quota-exceeded": { agent: string };
  "agent.quota-warning": { agent: string; limit: string; reached: boolean; percent?: number };
  "agent.unsupported": { agent: string; operation: string };
  "agent.protocol-mismatch": { agent: string };
  "agent.error": { agent: string };
  "load.cancelled": undefined;
  "queue.cleared-closed": undefined;
  "queue.cleared-next": { count: number };
  "session.earlier-unavailable": undefined;
  "session.earlier-unavailable-detail": undefined;
  "session.gone-open": undefined;
  "session.open-failed": { reason: string };
  "session.gone-restore": undefined;
  "session.restore-failed": { reason: string };
  "session.title-not-stored": { reason: string };
  "session.fork-failed": { reason: string };
  "session.rewind-failed": { reason: string };
  "session.rewound-unplaced": undefined;
  "session.restore-cancelled": undefined;
  "session.restore-unsupported": undefined;
  "session.reopen-unsupported-v1": undefined;
  "session.reopen-unsupported-v2": undefined;
  "session.resume-unsupported": undefined;
  "session.list-only": undefined;
  "agents.remove-hint": undefined;
  "log.traffic-disabled": undefined;
  "chat.stop-close-failed": { title: string };
  "options.none-session": undefined;
  "options.none-model": undefined;
  "options.hidden-session": undefined;
  "options.hidden-model": undefined;
  "chat.already-closed": undefined;
  "history.forget-live": undefined;
  "history.forget-needs-row": undefined;
  "history.forget-stale": undefined;
  "history.copy-needs-row": undefined;
  "history.delete-refused": { reason: string };
  "history.delete-failed": { reason: string };
  "history.copy-failed": undefined;
  "history.load-more-needs-row": undefined;
  "history.load-more-stale": undefined;
  "history.load-more-unavailable": undefined;
  "agents.edit-not-found": { agent: string };
  "agents.edit-bad-args": { agent: string };
  "agents.added": { name: string; scope: string };
  "agents.saved": { name: string; scope: string };
  "agents.remove-not-found": { agent: string };
  "agents.save-failed": { agent: string; reason: string };
  "agents.remove-failed": { agent: string; reason: string };
  "agents.removed": { agent: string; scope: string; revealed?: string };
  "option.rejected": { optionName: string; reason: string };
  "favorite.not-saved": { reason: string };
  "permission-rule.not-saved": { reason: string };
  "chats.none-open": undefined;
  "chat.message-full": undefined;
  "files.refused": { reason: FilesRefusal; request: FilesRefusalRequest; path?: string };
  "captured.copy-failed": undefined;
  "attachment.not-added": { kind: "file" | "image"; reason: string };
  "attachment.upload-cap": { kind: "file" | "image"; via: "file" | "pasted-image"; max: number };
  "attachment.unknown": { count: number };
  "launch.failed": { reason: string };
  "launch.already-starting": { agent: string };
  "launch.connection-lost": undefined;
  "consent.identity-changed": undefined;
  "consent.not-saved": { reason: string };
  "chat.previous-not-live": undefined;
  "overview.none-need-input": undefined;
  "overview.announcement": { text: string };
  "agents.session-stale": undefined;
  "agents.open-unknown-agent": undefined;
  "agents.open-gone": undefined;
  "configuration.missing-agent-definition": { agent: string };
  "configuration.file-problem": { file: string };
  "boundary.failure": { text: string };
  "restore.previous-unavailable": undefined;
  "project.refused": { reason: string };
  "recovery.reconnect-failed": { reason: string };
  "recovery.restart-failed": { reason: string };
  "recovery.retry-failed": { reason: string };
  "recovery.restart-refused": { reason: string };
  "recovery.restart-stale": undefined;
  "recovery.new-session-stale": undefined;
  "recovery.new-session-failed": { reason: string };
  "timeline.record": { text: string };
  "section.delivery": undefined;
  "section.rejected-work": undefined;
  "section.failed-work": undefined;
}

// Compile-time check: every code has a params entry and every params entry is a code.
type AssertSame<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const PARAM_KEYS_MATCH_CODES: AssertSame<keyof CatalogParams, MessageCode> = true;
void PARAM_KEYS_MATCH_CODES;

export type CatalogEntry<P = undefined> = {
  severity: Severity;
  lifetime: Lifetime;
  dismissible: boolean;
  /** The user must act on this message. */
  needsAction?: boolean;
  text(params: P): string;
};

type Catalog = { readonly [C in MessageCode]: CatalogEntry<CatalogParams[C]> };

/** Arguments of `messageText`: none for fixed sentences, one params object otherwise. */
export type MessageArgs<C extends MessageCode> = [CatalogParams[C]] extends [undefined]
  ? []
  : [params: CatalogParams[C]];

/**
 * A producer's notice port (4G): one catalog sentence, surfaced by its host —
 * the panel's bar while it is open, a native info/error notification otherwise.
 */
export type CommandNotice = <C extends MessageCode>(code: C, ...args: MessageArgs<C>) => void;

const START_NEW_CONSEQUENCE = "Start new uses a fresh agent context; it does not restore this conversation.";
const RETRY_CONSEQUENCE = "Retry keeps the original session target.";
const DELIVERY_SINGULAR = "Delivery could not be confirmed. The message was not sent again.";

export const CATALOG: Catalog = {
  "internal.unexpected": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Something went wrong.",
  },

  // --- child notices ---
  "child.stale-action": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "That action is no longer available for this subagent. Open an ancestor to continue.",
  },
  "child.target-refused": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "This action is not available for a subagent.",
  },
  "child.cancel-send-failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Could not request cancellation. No outcome was reported; you can try again while work is still active.",
  },
  "child.partial-invalidated": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This request was answered in another tab. The form here is no longer valid.",
  },

  // --- recovery card sentences (src/presentation/recoveryCopy.ts) ---
  "recovery.consequence-retry": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => RETRY_CONSEQUENCE,
  },
  "recovery.consequence-start-new": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => START_NEW_CONSEQUENCE,
  },
  "recovery.confirm-new-session": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent, cwd }) =>
      `Start a new session with ${agent} in ${cwd}? The previous agent context will not carry over. Your unsent message will be kept.`,
  },
  "recovery.open-failed": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent, cwd }) =>
      `Could not open this session with ${agent} in ${cwd}. Retry opening it or start a new session.`,
  },
  "recovery.restore-failed": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent, cwd }) =>
      `Could not restore this session with ${agent} in ${cwd}. Your displayed conversation has been kept, but the agent context is not restored.`,
  },
  "recovery.unsupported": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: () => "This agent cannot restore the previous session. Start a new session to continue with new agent context.",
  },
  "recovery.gone": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: () => "This session is no longer available. Start a new session to continue.",
  },

  // --- card headlines the host raises beside the cards (4D) ---
  // The armed Restart confirmation (the card and its bar entry say the same).
  "restart.confirm": {
    severity: "warning", lifetime: "sticky", dismissible: false,
    text: ({ agent, cwd }) => `Restart ${agent} in ${cwd}? The running turn stops immediately.`,
  },
  // The sign-in card's headline per flow state (src/webview/authCard.ts); `none` shows no card.
  "auth.card": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ state, failure }) => {
      switch (state) {
        case "none": return "";
        case "terminal-waiting": return "Waiting for sign-in in the terminal…";
        case "dismissed": return "Sign-in required.";
        case "waiting-pick": return "Sign-in required. Choose a method:";
        case "agent-running": return "Authenticating…";
        case "manual-waiting": return "Manual sign-in required.";
        case "setup-failed": return "Could not start sign-in. Retry sign-in or cancel.";
        case "auth-failed": return failure === "establishment-failed" ? "Establishment did not complete." : "Sign-in did not complete.";
      }
    },
  },
  "auth.signed-out": {
    severity: "success", lifetime: "transient", dismissible: true,
    text: () => "Signed out of the agent.",
  },
  "auth.sign-out-failed": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => `Could not sign out: ${reason}.`,
  },
  // The host composes the whole sentence of a subagent's recovery banner (src/host/childRecoveryCopy.ts).
  "child.recovery": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: ({ text }) => text,
  },

  // --- other tabs (cross-tab notices and tab handover frames) ---
  "tab.created": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title }) => `Created in another tab: ${title}.`,
  },
  "tab.renamed": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title }) => `Renamed in another tab: ${title}.`,
  },
  "tab.answered": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title }) => `Answered in another tab: ${title}.`,
  },
  "tab.stopped": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title }) => `Stopped in another tab: ${title}.`,
  },
  "tab.superseded": {
    severity: "warning", lifetime: "sticky", dismissible: false,
    text: () => "Read-only: a newer connection took over this tab.",
  },
  "tab.evicted": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This tab's saved context was released. The view starts fresh.",
  },
  "tab.stale": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: () => "This conversation could not be refreshed. Reload the page to continue.",
  },
  "tab.ended-while-away": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "The selected conversation ended while this tab was away.",
  },
  "tab.ended-with-title": {
    severity: "info", lifetime: "sticky", dismissible: true,
    text: ({ title }) => `The conversation ended while this tab was away: ${title}.`,
  },

  // --- turn end and health (src/timeline/reducer.ts, the chat aggregate) ---
  "stop.refusal": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "Turn ended: the agent declined this request.",
  },
  "stop.max-tokens": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "Turn ended: token limit reached.",
  },
  "stop.max-turn-requests": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "Turn ended: tool-call limit reached.",
  },
  "turn.stalled": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    // Copy contract: `450s` stays `450s`.
    text: ({ secondsSinceProgress, thresholdSeconds }) =>
      `No agent activity for ${Math.round(secondsSinceProgress)}s (inactivity warning after ${thresholdSeconds}s). The agent may still be working — this is not proof of a problem.`,
  },
  "turn.cancelled": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "turn cancelled",
  },

  // --- connection (src/webapp/main.ts) ---
  "connection.connecting": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Connecting to the server…",
  },
  "connection.not-authorized": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: () => "Not authorized",
  },
  "connection.disconnected": {
    severity: "warning", lifetime: "sticky", dismissible: false,
    text: () => "Disconnected",
  },
  "connection.reconnecting": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Reconnecting…",
  },
  "connection.unreachable": {
    severity: "warning", lifetime: "sticky", dismissible: false,
    text: () => "Server unreachable — retrying…",
  },

  // --- clone and duplicate ---
  "clone.used": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "This duplicate request was already used. Nothing was copied.",
  },
  "clone.expired": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "The duplicate request expired. Duplicate the tab again from the original tab.",
  },
  "duplicate.opening": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "Opening a duplicate tab…",
  },
  "duplicate.blocked": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Could not open a new tab. Allow pop-ups for this site, then try again.",
  },
  "duplicate.opened": {
    severity: "success", lifetime: "transient", dismissible: true,
    text: () => "Opened a duplicate tab.",
  },
  "duplicate.retry": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Could not duplicate this tab. Try again.",
  },
  "duplicate.expired": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "The duplicate request expired. Try again.",
  },
  "duplicate.failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: ({ reason }) => `Could not duplicate this tab: ${reason}.`,
  },

  // --- chat loading, delivery and receipts (src/client/receipts.ts) ---
  "chat.loading": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Loading conversation…",
  },
  "delivery.sending": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Sending…",
  },
  "delivery.accepted": {
    severity: "success", lifetime: "transient", dismissible: true,
    text: () => "The message was accepted.",
  },
  "delivery.not-accepted": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "The server did not accept this message. It is still in the composer.",
  },
  "delivery.unconfirmed-acceptance": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () => "Acceptance was not confirmed. The message is still in the composer.",
  },
  "delivery.uncertain": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    // UI-SPEC §13 #12/#13: one sentence per count; a count below one has no notice.
    text: ({ count }) =>
      count === 1
        ? DELIVERY_SINGULAR
        : `Delivery could not be confirmed for ${count} messages. They were not sent again.`,
  },
  // The timeline notice beside an uncertain prompt: the echo row stays, the draft is not restored.
  // The `-ran` variant is the v2 response that never arrived, the one case the client cannot rule out.
  "delivery.uncertain-not-restored": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "The agent may have received this message. It was not restored to the composer.",
  },
  "delivery.uncertain-ran": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "The agent may have received this message. It was not restored to the composer. It may already have run.",
  },
  "delivery.failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    // UI-SPEC §9.2/§13 #7–#10: the host reason is inert copy inserted before the
    // final period; the restore fact chooses the second sentence.
    text: ({ reason, restored }) => {
      const lead = reason === undefined ? "This message was not sent." : `This message was not sent: ${reason}.`;
      return `${lead} ${restored ? "The text is back in the composer." : "The text is kept in this tab."}`;
    },
  },
  "restore.success": {
    severity: "success", lifetime: "transient", dismissible: true,
    text: () => "Restored the unsent message.",
  },
  "restore.refused-draft": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "This tab's draft is newer. Clear it to restore the unsent message.",
  },
  "restore.origin-gone": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "That conversation is no longer open.",
  },
  "restore.origin-ended": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "That conversation is no longer open. The unsent message is kept in this tab.",
  },

  // --- attachments (src/webapp/uploadCopy.ts, src/webview/attachmentChips.ts) ---
  "send.whole-refusal": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () =>
      "This message could not be sent: an attachment can't be represented for this agent. Your text, attachments and files are still here. Remove or replace the attachment, then send again.",
  },
  "attachment.uri-only": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () =>
      "Image not attached: file paths copied from a file manager can't be attached here. Choose the file again with Attach files.",
  },
  "attachment.restart-unavailable": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () => "Attachment bytes are unavailable after the server restarted. Re-add the file to send it.",
  },
  // The same sentence when it refused a whole send: an error, as before 4C.
  "send.restart-unavailable": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Attachment bytes are unavailable after the server restarted. Re-add the file to send it.",
  },
  "attachment.snapshot-unavailable": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () => "Bytes are unavailable on this connection. Remove the attachment or re-add the file.",
  },
  "attachment.bytes-unavailable": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () =>
      "This attachment's bytes are unavailable. The message is still in Failed to send; re-add the file before sending.",
  },
  "attachment.stop-bytes-unavailable": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () =>
      "This stopped draft has attachments that cannot be recovered here. Discard the stopped work to remove them, or re-add the files after recovering.",
  },

  // --- stop outcomes (src/webapp/features/stopFeature.ts) ---
  "stop.conversation-stopped": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ cleared, hasFailed, clearedNext }) => {
      const queued = cleared > 0
        ? `Cleared ${cleared} queued message${cleared === 1 ? "" : "s"}.`
        : "";
      const next = clearedNext !== undefined && clearedNext > 0
        ? `Cleared ${clearedNext} message${clearedNext === 1 ? "" : "s"} that ${clearedNext === 1 ? "was" : "were"} about to send.`
        : "";
      const stop = ["Conversation stopped.", queued, next].filter((part) => part.length > 0).join(" ");
      return hasFailed ? `${stop} Failed messages are still available.` : stop;
    },
  },
  "stop.successor": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title, successor }) => `Stopped ${title}. Showing ${successor}.`,
  },
  "stop.successor-launcher": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ title }) => `Stopped ${title}. No other conversation is open; showing the new-conversation launcher.`,
  },
  "item.not-stoppable": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "This item can no longer be stopped.",
  },
  "item.stop-not-accepted": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "The agent did not accept the stop request.",
  },

  // --- agent and session notices (src/chat/chatAggregate.ts, src/chat/promptDelivery.ts) ---
  "prompt.failed": {
    // The prefix stays parametrised for now; the headline/detail split comes later.
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ detail }) => `prompt failed: ${detail}`,
  },
  // Delivery outcome of a failed prompt (proposal 4a rule 7): an error response to a v2
  // `session/prompt` means the message was not inserted; on v1 the outcome is unknown.
  // The agent's own text is the attributed detail under the headline.
  "prompt.not-sent": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ agent }) => `${agent} reported an error. The message was not sent.`,
  },
  "prompt.uncertain": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ agent }) => `${agent} reported an error. It is not known whether the message was sent.`,
  },
  // A stop reason this client does not know: the turn ended, say so (proposal 4a).
  "stop.unknown": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: ({ reason }) => `Turn ended (reason: ${reason})`,
  },
  // The agent process died: the crash row stays in the timeline, this is the bar's
  // sticky message until the chat reconnects or closes (the stderr tail is its detail).
  "agent.crashed": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: () => "Agent process exited unexpectedly",
  },
  // A live `notice` update from the agent (v2): an event for the bar only, no timeline
  // row. The severity comes from the agent (unknown -> info); it never needs action.
  "agent.notice": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent, title }) => `${agent}: ${title}`,
  },
  "agent.v1-fallback": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "Agent speaks ACP v1; reconnected with v1",
  },
  // Classified agent errors (proposal 4a). The agent's own text is only ever the detail.
  "agent.auth-required": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent }) => `${agent} needs you to log in.`,
  },
  "agent.session-gone": {
    severity: "warning", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent }) => `${agent} no longer has this session.`,
  },
  "agent.cancelled": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "Cancelled.",
  },
  "agent.rejected-request": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ agent }) => `${agent} rejected the request.`,
  },
  "agent.quota-exceeded": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: ({ agent }) => `${agent} has reached a usage limit.`,
  },
  "agent.quota-warning": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: ({ agent, limit, reached, percent }) =>
      `${agent} ${reached ? "has reached" : "is close to"} a usage limit: ${limit}${reached || percent === undefined ? "" : `, ${percent}% used`}.`,
  },
  "agent.unsupported": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: ({ agent, operation }) => `${agent} does not support ${operation}.`,
  },
  "agent.protocol-mismatch": {
    severity: "error", lifetime: "sticky", dismissible: false, needsAction: true,
    text: ({ agent }) => `${agent} uses an unsupported protocol version.`,
  },
  "agent.error": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ agent }) => `${agent} reported an error.`,
  },
  "load.cancelled": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "Load cancelled",
  },
  "queue.cleared-closed": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "Queued messages cleared: this chat was closed.",
  },
  "queue.cleared-next": {
    severity: "info", lifetime: "record", dismissible: false,
    text: ({ count }) => `Cleared ${count} message${count === 1 ? "" : "s"} that ${count === 1 ? "was" : "were"} about to send.`,
  },
  "session.earlier-unavailable": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "⚠ Earlier messages unavailable",
  },
  "session.earlier-unavailable-detail": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "This session resumed without a transcript. The agent still has the context.",
  },
  "session.gone-open": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "This session no longer exists on the agent side. It was removed from local history.",
  },
  "session.open-failed": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ reason }) => `Couldn't load this session: ${reason}. Some observed updates may have been retained.`,
  },
  "session.gone-restore": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "The previous session no longer exists on the agent side. It was removed from local history.",
  },
  "session.restore-failed": {
    severity: "error", lifetime: "record", dismissible: false,
    text: ({ reason }) => `Couldn't restore the previous session: ${reason}. The previous transcript is intact.`,
  },
  "session.fork-failed": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => `Could not fork this chat: ${reason}.`,
  },
  "session.rewind-failed": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => `Could not go back to this message: ${reason}.`,
  },
  "session.rewound-unplaced": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () => "The agent removed the end of this conversation, but which messages is not known here. Reopen the chat to see what is left.",
  },
  "session.title-not-stored": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: ({ reason }) => `The agent didn't store the new title: ${reason}. It is only used here.`,
  },
  "session.restore-cancelled": {
    severity: "info", lifetime: "record", dismissible: false,
    text: () => "Session restoration cancelled — the previous transcript is intact",
  },
  "session.restore-unsupported": {
    severity: "warning", lifetime: "record", dismissible: false,
    text: () =>
      "session/load and session/resume are not advertised — the previous session cannot be restored; start a new chat to continue in a fresh session",
  },
  "session.reopen-unsupported-v1": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "session/load is not advertised by this connection — the session cannot be reopened",
  },
  "session.reopen-unsupported-v2": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "session/resume is not advertised by this connection — the session cannot be reopened",
  },
  "session.resume-unsupported": {
    severity: "error", lifetime: "record", dismissible: false,
    text: () => "session/resume is not advertised by this connection — the session cannot be resumed",
  },
  "session.list-only": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This agent can list sessions but cannot reopen them.",
  },

  // --- VS Code native messages (src/extension.ts, src/vscode/panel.ts) ---
  "agents.remove-hint": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "Right-click an agent row in the Agents view to remove it.",
  },
  "log.traffic-disabled": {
    severity: "warning", lifetime: "transient", dismissible: false, needsAction: true,
    text: () =>
      "Traffic logging is disabled. Enabling it logs every JSON-RPC frame — frames can include sensitive content (prompts, file contents, credentials).",
  },
  "chat.stop-close-failed": {
    severity: "warning", lifetime: "sticky", dismissible: true, needsAction: true,
    text: ({ title }) => `Stop and close failed for ${title} — the agent process may still be running.`,
  },
  "options.none-session": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This agent has no session options.",
  },
  "options.none-model": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This agent has no model options.",
  },
  "options.hidden-session": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This agent's session options are hidden by its agent definition.",
  },
  "options.hidden-model": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This agent's model options are hidden by its agent definition.",
  },
  // --- option and favorite write failures (4B; field-scoped sticky messages) ---
  "option.rejected": {
    severity: "error", lifetime: "sticky", dismissible: true,
    text: ({ optionName, reason }) => `Couldn't set ${optionName}: ${reason}. Reverted.`,
  },
  "favorite.not-saved": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: ({ reason }) => `Favorite not saved: ${reason}`,
  },
  "permission-rule.not-saved": {
    severity: "error", lifetime: "sticky", dismissible: true,
    text: ({ reason }) => `This request was allowed, but the rule was not saved. ${reason}`,
  },
  "chats.none-open": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "No open chats.",
  },
  "chat.message-full": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: () => "This does not fit into the message any more.",
  },
  // The coordinator's answer to an activation whose target is already closed.
  "chat.already-closed": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This conversation has closed",
  },
  // --- Agents-view history commands (4G; the palette/tree refusals) ---
  // The web app answers the same rows with its own one-shot row statuses
  // (src/server/agentsCopy.ts); these sentences are the VS Code command copy.
  "history.forget-live": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "Only sessions stored in local history can be forgotten; live-listed sessions are managed by the agent.",
  },
  "history.forget-needs-row": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "Forget Session needs a local history row: select a session under an agent in the Agents view and use its context menu.",
  },
  "history.forget-stale": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "That session is no longer in local history for the selected folder.",
  },
  "history.delete-refused": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ reason }) => reason,
  },
  "history.delete-failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: ({ reason }) => reason,
  },
  "history.copy-needs-row": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "Copy Session ID needs a session row in the Agents view.",
  },
  "history.copy-failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Couldn't copy the session ID to the clipboard.",
  },
  "history.load-more-needs-row": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "Load More Sessions needs the 'Load more…' row of an agent in the Agents view.",
  },
  "history.load-more-stale": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "That listing belongs to a previous history folder.",
  },
  "history.load-more-unavailable": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "No live session listing to continue for that agent.",
  },
  // --- agent-management notices (4G; the panel's form and removal flow) ---
  "agents.edit-not-found": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent }) => `Agent "${agent}" not found.`,
  },
  "agents.edit-bad-args": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent }) =>
      `Cannot pre-fill the args of "${agent}" — the stored agent definition is malformed (args must be an array of strings). Edit the setting "schaltpult.agents" to fix it.`,
  },
  "agents.added": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ name, scope }) =>
      `Added "${name}" to ${scope}. Env and further fields live under schaltpult.agents in Settings.`,
  },
  "agents.saved": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ name, scope }) =>
      `Saved "${name}" to ${scope}. Env and further fields live under schaltpult.agents in Settings.`,
  },
  "agents.remove-not-found": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent }) => `Agent "${agent}" was not found in your settings.`,
  },
  "agents.save-failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: ({ agent, reason }) => `Saving "${agent}" failed: ${reason}`,
  },
  "agents.remove-failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: ({ agent, reason }) => `Removing "${agent}" failed: ${reason}`,
  },
  "agents.removed": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent, scope, revealed }) =>
      `Removed "${agent}" from ${scope}.${revealed === undefined ? "" : ` The ${revealed} definition is now in effect.`}`,
  },

  // --- files drawer, captured bodies and attachment/paste refusals (4F) ---
  "files.refused": {
    severity: "warning", lifetime: "transient", dismissible: true,
    text: ({ reason, request, path }) => refusalSentence(reason, request, path),
  },
  "captured.copy-failed": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: () => "Copy failed.",
  },
  "attachment.not-added": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: ({ kind, reason }) => `${kind === "file" ? "File" : "Image"} not attached: ${reason}`,
  },
  "attachment.upload-cap": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    // The rejected file/paste notice; the wrapper says which ingress it was.
    text: ({ kind, via, max }) =>
      `${kind === "file" ? "File" : "Image"} not attached: Only ${max} attachments per chat — the ${via === "pasted-image" ? "pasted image" : "file"} was not added.`,
  },
  "attachment.unknown": {
    severity: "warning", lifetime: "sticky", dismissible: true,
    text: ({ count }) => count === 1
      ? "One attachment could not be found and was not sent."
      : `${count} attachments could not be found and were not sent.`,
  },

  // --- `notice` frames (src/messages/noticeFrames.ts) ---
  // A notice without a chat is one transient bar entry under the single key "notice":
  // its severity, lifetime and dismissal come from these entries. A notice with a chat and
  // a tone is a timeline row (the tone is its severity, the bar's record entry follows the
  // row), so the entries of those codes describe that record.
  "launch.failed": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ reason }) => `Launch failed (${reason})`,
  },
  "launch.already-starting": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent }) => `${agent} is already starting in this project.`,
  },
  // The launcher's reason when the connection drops before a start is answered.
  "launch.connection-lost": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "Connection lost — start again.",
  },
  "consent.identity-changed": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "The agent definition changed since the consent card was shown — consent again to launch the updated command.",
  },
  "consent.not-saved": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ reason }) =>
      `Consent could not be saved (${reason}) — the launch was refused. Retry after fixing the state directory.`,
  },
  "chat.previous-not-live": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "The previous conversation is no longer live on this server.",
  },
  "overview.none-need-input": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "No conversation needs input.",
  },
  // What the overview announces for a next-input request whose answer is a notice.
  "overview.announcement": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ text }) => text,
  },
  "agents.session-stale": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "That session is no longer shown here.",
  },
  "agents.open-unknown-agent": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "That agent is no longer configured.",
  },
  // The same sentence as `session.gone-open`, which is an error record on a timeline.
  "agents.open-gone": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This session no longer exists on the agent side. It was removed from local history.",
  },
  "configuration.missing-agent-definition": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent }) => missingAgentDefinitionSentence(agent),
  },
  // Someone edited agents.json or settings.json by hand; `detail` says what is wrong.
  "configuration.file-problem": {
    severity: "error", lifetime: "sticky", dismissible: true,
    text: ({ file }) => `${file} has an error. What cannot be read is not used until it is repaired.`,
  },
  // A channel built without a message center answers a failure with one notice.
  "boundary.failure": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ text }) => text,
  },
  // The launcher's sentence when a refused restore carries no text of its own.
  "restore.previous-unavailable": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "The previous conversation could not be restored.",
  },
  "project.refused": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: ({ reason }) => `Refused: ${reason}`,
  },
  "recovery.reconnect-failed": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => reason,
  },
  "recovery.restart-failed": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => reason,
  },
  "recovery.retry-failed": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => reason,
  },
  "recovery.restart-refused": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => reason,
  },
  "recovery.restart-stale": {
    severity: "warning", lifetime: "record", dismissible: true,
    text: () => "That restart confirmation is no longer valid. Nothing was restarted.",
  },
  "recovery.new-session-stale": {
    severity: "warning", lifetime: "record", dismissible: true,
    text: () => "That new-session confirmation is no longer valid. Nothing was created.",
  },
  "recovery.new-session-failed": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ reason }) => `Could not start a new session: ${reason}. Your unsent message is still in this chat.`,
  },

  // --- timeline records and form-section pointers (src/webview/legacyMessages.ts) ---
  // A toned timeline row carries its own sentence; the bar entry takes the row's tone.
  "timeline.record": {
    severity: "error", lifetime: "record", dismissible: true,
    text: ({ text }) => text,
  },
  // The web app's form sections stay forms; the bar points at each one with "Go to".
  // Pointers only: at info they never keep a newer status sentence off the line.
  "section.delivery": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Delivery",
  },
  "section.rejected-work": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Not sent",
  },
  "section.failed-work": {
    severity: "info", lifetime: "sticky", dismissible: false,
    text: () => "Failed to send",
  },
};

/** The catalog sentence for one code. */
export function messageText<C extends MessageCode>(code: C, ...args: MessageArgs<C>): string {
  const entry = CATALOG[code] as CatalogEntry<CatalogParams[C]>;
  return entry.text(args[0] as CatalogParams[C]);
}

/** The catalog sentence for a runtime code with runtime params (one cast). */
export function messageTextUnchecked(code: MessageCode, params: unknown): string {
  const entry = CATALOG[code] as { text(params: unknown): string };
  return entry.text(params);
}
