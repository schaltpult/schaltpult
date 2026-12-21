import type { InteractionCapabilities } from "./interactionForms.js";

/** The one chat presentation both hosts select: the VS Code panel and the browser mount
 * the same refreshed markup and stylesheet. */
export const CHAT_PRESENTATION: Pick<InteractionCapabilities, "presentation"> = { presentation: "refreshed" };

/** The VS Code host opens a native diff editor for tool/review-diff, so its refreshed rows keep the Review diff button. */
export const VSCODE_DIFF_REVIEW: Pick<InteractionCapabilities, "hostDiffReview"> = { hostDiffReview: true };
