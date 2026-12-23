// The "agent is waiting for your answer" banner over the transcript panels
// ("Review changes", "Search earlier messages"), in the web app and VS Code.

import { REVIEW_COPY } from "../presentation/changeReview.js";
import { h } from "./dom.js";

export type WaitingBanner = {
  readonly el: HTMLElement;
  setWaiting(waiting: boolean): void;
};

export function createWaitingBanner(waiting: boolean): WaitingBanner {
  const el = h("p", "review-waiting");
  el.dataset.role = "review-waiting";
  el.setAttribute("role", "status");
  el.textContent = REVIEW_COPY.waiting;
  const setWaiting = (next: boolean): void => { el.hidden = !next; };
  setWaiting(waiting);
  return { el, setWaiting };
}
