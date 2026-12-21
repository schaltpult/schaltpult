// The host-owned one-shot row status strings the browser Agents
// command family answers with. These are host facts, never persisted; a
// refusal always ends in a snapshot or one of these lines.

export const AGENTS_STATUS_TEXT = {
  /** A session row addressed after it left the current snapshot. */
  sessionStale: "That session is no longer shown here.",
  /** A forget addressed at a local row that is no longer stored. */
  forgetStale: "That session is no longer in local history for the selected folder.",
  /** A load-more, retry or refresh whose operation is gone or replaced. */
  listingUnavailable: "That listing is no longer available.",
  /** A command from a tab that has no project selected. */
  noProject: "Open a project to see its history.",
  /** A command naming a project this connection is not bound to. */
  projectNotConnected: "This tab is not connected to the project. Reload the page.",
  /** An open for an agent that left the catalog. */
  openUnknownAgent: "That agent is no longer configured.",
  /** An open whose exact agent definition consent was withdrawn. */
  openConsentRevoked: "Discovery access for this agent is no longer granted.",
  /** An open the agent's cached capabilities cannot satisfy. */
  openUnsupported: "This agent cannot reopen that session.",
  /** An open whose load answered "no such session" — pruned from local history. */
  openGone: "This session no longer exists on the agent side. It was removed from local history.",
  /** An open that failed for any other reason (UI-SPEC §6 failure detail). */
  openFailed: "Could not open the session. Start a new conversation.",
  /** The consent grant could not be persisted. */
  consentFailed: "Discovery access could not be saved. Try again.",
  /** The agent's agent definition changed between display and confirmation. */
  consentSuperseded: "The agent's command changed. Review it again before granting.",
  /** A sign-in method that is no longer answerable on this operation. */
  authStale: "That sign-in method is no longer available. Refresh to try again.",
  /** The agent rejected the authenticate request. */
  authFailed: "Sign-in did not complete. Choose a method to try again.",
  /** The shared copy path succeeded. */
  copySuccess: "Copied",
  /** The shared copy path was rejected by the clipboard. */
  copyFailure: "Copy failed.",
} as const;
