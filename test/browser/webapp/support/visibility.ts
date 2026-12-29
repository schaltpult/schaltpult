// Headless Chromium never hides a page, so specs that exercise visibility
// install this shim before navigating. It owns the truth the app reads
// (`visibilityState`/`hidden`) and models the one consequence that matters for
// the read-ack gate: a hidden document does not run requestAnimationFrame
// callbacks — they are queued and resume on becoming visible. A real OS-level
// hidden tab is not claimed (UI-SPEC §18).
import type { Page } from "@playwright/test";

const SHIM = `(() => {
  let state = document.visibilityState;
  const realRaf = window.requestAnimationFrame.bind(window);
  const queued = [];
  window.requestAnimationFrame = callback => {
    if (state !== "visible") { queued.push(callback); return queued.length; }
    return realRaf(callback);
  };
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => state === "hidden" });
  window.__setVisibility = next => {
    state = next;
    document.dispatchEvent(new Event("visibilitychange"));
    if (next === "visible") for (const callback of queued.splice(0)) realRaf(callback);
  };
})();`;

/** The shim defines `document.visibilityState` and `window.requestAnimationFrame`, which every Chromium used by the suite provides. */
export const visibilitySupported = true;

/** Install the shim BEFORE the page navigates. */
export async function installVisibilityShim(page: Page): Promise<void> {
  await page.addInitScript({ content: SHIM });
}

/** Change the document's visibility and dispatch `visibilitychange`. */
export async function setVisibility(page: Page, state: "hidden" | "visible"): Promise<void> {
  await page.evaluate(next => (window as unknown as { __setVisibility(s: string): void }).__setVisibility(next), state);
}
