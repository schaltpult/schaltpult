// Hides and shows the whole left pane (Agents and Chats) beside the chat.

import { isImeComposing } from "../../webview/ime.js";
import { pressed } from "../../webview/shortcuts.js";
import type { AppearanceStorage } from "../appearance.js";
import { readFlag, writeFlag } from "../safeStorage.js";
import type { ShellController } from "../shell.js";
import { isNarrow } from "../viewport.js";

/** Present while the left pane is hidden in this browser. */
export const LEFT_PANE_STORAGE_KEY = "schaltpult.leftPane";

type LeftPaneFeatureCtx = {
  readonly shell: Pick<ShellController, "regions" | "sizes" | "setSizes">;
  readonly storage: AppearanceStorage | undefined;
  readonly signal: AbortSignal;
};

export function mountLeftPaneFeature({ shell, storage, signal }: LeftPaneFeatureCtx): void {
  const { leftPaneShow, leftPaneClose, rail } = shell.regions;

  function toggle(): void {
    const railHidden = !shell.sizes().railHidden;
    writeFlag(storage, LEFT_PANE_STORAGE_KEY, railHidden, "hidden");
    // Focus must not stay on something that is no longer shown.
    const { activeElement } = document;
    const losesFocus = railHidden ? rail.contains(activeElement) : activeElement === leftPaneShow;
    shell.setSizes({ ...shell.sizes(), railHidden });
    if (losesFocus) (railHidden ? leftPaneShow : leftPaneClose).focus();
  }

  leftPaneShow.addEventListener("click", toggle, { signal });
  leftPaneClose.addEventListener("click", toggle, { signal });
  document.addEventListener("keydown", event => {
    // A narrow window has tabs in place of the pane.
    if (event.defaultPrevented || isImeComposing(event) || !pressed("leftPane", event) || isNarrow()) return;
    if (document.querySelector("[aria-modal='true']")?.checkVisibility() === true) return;
    event.preventDefault();
    toggle();
  }, { signal });

  if (readFlag(storage, LEFT_PANE_STORAGE_KEY, "hidden")) shell.setSizes({ ...shell.sizes(), railHidden: true });
}
