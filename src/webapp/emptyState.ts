// One empty-state primitive for the chat, Files and the
// secondary surfaces. Every host string stays inert text; the icon is built by
// the stage-3 SVG module, so this module carries no markup sink.

import { icon, type IconName } from "../webview/icons.js";
import { brandMark } from "./brand.js";

export type EmptyStateAction = {
  label: string;
  /** Receives the action button, so the caller can mark it busy. */
  onClick: (button: HTMLButtonElement) => void;
  /** A caller-owned data-role existing specs keep matching. */
  role?: string;
};

export type EmptyStateOptions = {
  /** "brand" shows the product mark in place of a badge glyph. */
  icon: IconName | "brand";
  title: string;
  body: string;
  action?: EmptyStateAction;
  /** A caller-built node below the action (for example a recent-projects list). */
  extra?: HTMLElement;
};

export function emptyState(options: EmptyStateOptions): HTMLElement {
  const root = document.createElement("div");
  root.className = "acp-empty";

  const badge = document.createElement("div");
  badge.className = "acp-empty-icon";
  badge.setAttribute("aria-hidden", "true");
  if (options.icon === "brand") {
    badge.classList.add("acp-empty-brand");
    badge.append(brandMark(56));
  } else {
    badge.append(icon(options.icon, 40));
  }
  root.append(badge);

  const title = document.createElement("h3");
  title.className = "acp-empty-title";
  title.textContent = options.title;
  root.append(title);

  const body = document.createElement("p");
  body.className = "acp-empty-body";
  body.textContent = options.body;
  root.append(body);

  if (options.action !== undefined) {
    const action = document.createElement("button");
    action.type = "button";
    action.className = "acp-btn";
    action.dataset.variant = "primary";
    if (options.action.role !== undefined) action.dataset.role = options.action.role;
    action.textContent = options.action.label;
    const onClick = options.action.onClick;
    action.addEventListener("click", () => onClick(action));
    root.append(action);
  }

  if (options.extra !== undefined) {
    const extra = document.createElement("div");
    extra.className = "acp-empty-extra";
    extra.append(options.extra);
    root.append(extra);
  }

  return root;
}
