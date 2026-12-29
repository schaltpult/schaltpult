// N-1: the host-neutral chat command layer. The VS Code panel and the browser
// server both handle these commands against a resolved `ChatAggregate`; the
// domain part (lookups, membership checks, aggregate calls, answer
// re-validation) lives once in src/application/chatCommands/. Presentation
// stays in each host: frames, `post(...)`, re-rendering, focus, native dialogs,
// log prefixes and the message-center failures that follow an outcome.
//
// Every function takes the already resolved aggregate (each host resolves it
// the way it always did) plus the typed payload, and returns a small outcome.
// Where the two hosts differ on purpose or by drift the difference is an
// explicit named option; each option is listed in docs/CHAT-COMMANDS-DRIFT.md.
// No `vscode`, no `server/` modules, no DOM, no presentation imports.
//
// This module is the stable re-export barrel over the domain clusters.

export { removeQueuedPrompt, readQueuedPromptText, earlierPromptsFrame, selectSessionOption, clearQueuedPrompts, resumeQueuedPrompts, updateScheduledPrompt, sendWaitingPrompt, answerUsageLimit, setChatAutoContinue, clearQueueForTeardown } from "./chatCommands/queue.js";
export { dismissTurnHealth, setChatAutoApprove, cancelToolItem, answerPermission, saveAnsweredRule, answerElicitation, resolveUrlCard } from "./chatCommands/interactions.js";
export { locateToolLocation } from "./chatCommands/toolLocation.js";
export { cancelCapturedTurn, cancelLiveTurn, resolveDirectedCounterpart, missingAgentDefinitionNotice, decideLaunch, reconnectConsentDecision, confirmReplacement, startReplacementSession, moveReplacementDraft, forkChat, signOutChat, rewindChat } from "./chatCommands/launch.js";
export { mayPresentCompletedChat, retryFailedNotice, replacementOutcomeNotice, restartConfirmNotice, runRestartPort, reconnectFailedNotice, newSessionStaleNotice, restartRefusedNotice, launchRefusal, armRestartGuarded } from "./chatCommands/recovery.js";
export { consentIdentityChangedNotice, childStaleActionNotice, childCancelSendFailedNotice, flushConsentDurably, grantShownConsent, childCancelEffect } from "./chatCommands/consent.js";
