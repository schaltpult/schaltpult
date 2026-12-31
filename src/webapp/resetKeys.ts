// The fixed browser key lists reset-all clears (spec 10.2). Never
// localStorage.clear(): the origin may be shared with other apps on
// localhost:<port>. Constants come from their owning modules where exported;
// the three the owners keep private are named here and pinned by a test.

import { FILES_HINT_KEY } from "../files/contract.js";
import { FILES_TREE_HEIGHT_KEY } from "./filesState.js";
import {
  DENSITY_STORAGE_KEY,
  THEME_DARK_STORAGE_KEY,
  THEME_LIGHT_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from "./appearance.js";
import { DISPLAY_MODES_STORAGE_KEY } from "./displayModes.js";
import { CHAT_SIDEBAR_STORAGE_KEY } from "./features/chatSidebarFeature.js";
import { LEFT_PANE_STORAGE_KEY } from "./features/leftPaneFeature.js";
import { FOLD_STORAGE_KEY } from "./foldStorage.js";
import { NOTIFICATIONS_STORAGE_KEY, SOUND_STORAGE_KEY } from "./features/notificationsFeature.js";
import { COLLAPSED_GROUPS_KEY, OTHER_SUBAGENTS_STORAGE_KEY } from "./features/runningGroupsFeature.js";
import { PENDING_ACTIONS_KEY, RESUME_KEY } from "../client/resumeToken.js";
import { INPUT_ROUND_KEY } from "../client/nextInput.js";
import { SWITCH_TARGET_KEY } from "../client/switchTarget.js";
import { AGENTS_HEIGHT_KEY, DRAWER_KEY, RAIL_WIDTH_KEY } from "./shell.js";
import { LAST_CHAT_KEY, LAST_PROJECT_KEY } from "../client/tabHints.js";

/** Owned by main.ts / chatMountFeature.ts (private there; a test pins the literals). */
export { LAST_CHAT_KEY, LAST_PROJECT_KEY };
export const COMPOSER_HEIGHT_KEY = "schaltpult.composerHeight";
/** Set after a reset so the reloaded tab can show the one-line notice. */
export const RESET_NOTICE_KEY = "schaltpult.resetNotice";

export const RESET_LOCAL_STORAGE_KEYS: readonly string[] = [
  THEME_STORAGE_KEY,
  THEME_DARK_STORAGE_KEY,
  THEME_LIGHT_STORAGE_KEY,
  DENSITY_STORAGE_KEY,
  DISPLAY_MODES_STORAGE_KEY,
  COMPOSER_HEIGHT_KEY,
  NOTIFICATIONS_STORAGE_KEY,
  SOUND_STORAGE_KEY,
  OTHER_SUBAGENTS_STORAGE_KEY,
  CHAT_SIDEBAR_STORAGE_KEY,
  FOLD_STORAGE_KEY,
  LEFT_PANE_STORAGE_KEY,
];

export const RESET_SESSION_STORAGE_KEYS: readonly string[] = [
  RAIL_WIDTH_KEY,
  AGENTS_HEIGHT_KEY,
  DRAWER_KEY,
  LAST_CHAT_KEY,
  LAST_PROJECT_KEY,
  RESUME_KEY,
  PENDING_ACTIONS_KEY,
  FILES_HINT_KEY,
  FILES_TREE_HEIGHT_KEY,
  SWITCH_TARGET_KEY,
  COLLAPSED_GROUPS_KEY,
  INPUT_ROUND_KEY,
];

/** Remove exactly the listed keys; unrelated keys on the origin survive. */
export function clearResetBrowserKeys(local: Pick<Storage, "removeItem">, session: Pick<Storage, "removeItem">): void {
  for (const key of RESET_LOCAL_STORAGE_KEYS) {
    try { local.removeItem(key); } catch { /* storage may be unavailable */ }
  }
  for (const key of RESET_SESSION_STORAGE_KEYS) {
    try { session.removeItem(key); } catch { /* storage may be unavailable */ }
  }
}
