// The chat's presentation: transcript rows, cards, code chrome, composer card, slash popup.
// One stylesheet for both hosts (composed into PANEL_RULES). Rules reference `--ui-*` tokens
// only; each host maps them in uiTokens.ts. Moved from the browser's REFRESH_CHAT and
// REFRESH_COMPOSER layers.

import transcript from "./chatTranscript.css";
import composer from "./chatComposer.css";

/** Transcript and cards. Consecutive tool rows form one card without a wrapper element:
 * the timeline orders rows by its direct children, so grouping is drawn with
 * adjacent-sibling and :has() selectors. */
export const CHAT_TRANSCRIPT_RULES = `
${transcript}`;

/** The composer card: the status bar mounts into the toolbar, so one border, shadow and
 * focus ring own the whole input surface. */
export const CHAT_COMPOSER_RULES = `
${composer}`;
