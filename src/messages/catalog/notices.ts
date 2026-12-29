// Part of the message catalog: \`notice\` frames (src/messages/noticeFrames.ts).

import type { Catalog } from "../catalogShape.js";
import { missingAgentDefinitionSentence } from "../missingAgentDefinition.js";

export const NOTICES_CATALOG: Pick<Catalog,
  | "launch.failed"
  | "launch.already-starting"
  | "launch.connection-lost"
  | "consent.identity-changed"
  | "consent.not-saved"
  | "chat.previous-not-live"
  | "overview.none-need-input"
  | "overview.announcement"
  | "agents.session-stale"
  | "agents.open-unknown-agent"
  | "agents.open-gone"
  | "configuration.missing-agent-definition"
  | "configuration.file-problem"
  | "boundary.failure"
  | "restore.previous-unavailable"
  | "project.refused"
  | "recovery.reconnect-failed"
  | "recovery.restart-failed"
  | "recovery.retry-failed"
  | "recovery.restart-refused"
  | "recovery.restart-stale"
  | "recovery.new-session-stale"
  | "recovery.new-session-failed"
> = {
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
};
