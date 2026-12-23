// The words of the two display modes, the same in every client.

import type { DisplayModeKind, VisibilityMode } from "../wire/visibilityMode.js";

export const MODE_LABEL: Readonly<Record<VisibilityMode, string>> = {
  auto: "Auto-collapse", collapsed: "Collapsed", show: "Show", hide: "Hide",
};

export const MODE_SUBJECT: Readonly<Record<DisplayModeKind, string>> = { reasoning: "Reasoning", tool: "Tool calls" };
