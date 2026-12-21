// Shared permission-card body builders: the heading/head (normal, refreshed
// with icon, or none for the refreshed settled receipt), Open-file location
// buttons, raw-input summary, the no-options hint, the options row (pending
// or settled), and the settled auto-approved badge plus provenance line.
// Builders append into the given container so the DOM order stays identical
// across the pending card and both settled branches.

import type { AutoApprovalSource } from "../subagents/interactions.js";
import { icon } from "./icons.js";
import { kindIconName } from "./toolRow.js";
import { h } from "./dom.js";
import { basename } from "../util/format.js";
import { optionClass, rawSummary } from "./cardParts.js";

/** Settled-card provenance copy, mapped
 * from the projected enum. The renderer never derives provenance from the
 * toggle or autoPicked; each durable layer is named explicitly. */
const AUTO_APPROVAL_BY_GLOBAL_SETTING = "Auto-approval enabled by Settings (global)";
const AUTO_APPROVAL_BY_PROJECT_SETTING = "Auto-approval enabled by Settings (this project)";
const AUTO_APPROVAL_BY_CHAT = "Auto-approval enabled for this conversation";

/** Every widened provenance member has host-owned copy; unknown runtime
 * values (older fixtures) fall through to rendering nothing. */
const AUTO_APPROVAL_COPY: Record<AutoApprovalSource, string> = {
  "setting-global": AUTO_APPROVAL_BY_GLOBAL_SETTING,
  "setting-project": AUTO_APPROVAL_BY_PROJECT_SETTING,
  chat: AUTO_APPROVAL_BY_CHAT,
};

export type PermissionCardData = {
  title: string;
  toolKind?: string;
  locations?: readonly { path: string; line?: number }[];
  rawInput?: string;
  options: readonly { optionId: string; name: string; kind: string }[];
  autoPicked?: boolean;
  autoApprovalSource?: AutoApprovalSource;
  outcome?: string;
};

export type PermissionChoices =
  | {
      kind: "pending";
      interactionId: string;
      answered: Set<string>;
      onAnswer(optionId: string): void;
    }
  | { kind: "settled"; chosenOptionId?: string };

export type PermissionBodyOptions = {
  /** "none" skips the heading/head (the refreshed settled card draws its receipt instead). */
  head: "normal" | "refreshed" | "none";
  openLocation?: boolean;
  onOpenLocation(index: number): void;
  choices: PermissionChoices;
  /** Only settled audit cards carry the auto-approved badge and provenance line. */
  autoApproval: "settled" | "none";
  /** The settled refreshed card nests the fact rows under a collapsed Details. */
  factsInDetails?: boolean;
};

export function appendLocationButtons(
  container: HTMLElement,
  locations: readonly { path: string; line?: number }[],
  onOpen: (index: number) => void,
): void {
  for (const [index, loc] of locations.entries()) {
    const btn = h("button", "loc");
    btn.textContent = `Open file — ${basename(loc.path)}${loc.line !== undefined ? `:${loc.line}` : ""}`;
    btn.title = loc.path;
    btn.addEventListener("click", () => onOpen(index));
    container.appendChild(btn);
  }
}

export function appendRawInput(container: HTMLElement, rawInput: string | undefined): void {
  if (rawInput !== undefined && rawInput !== "") {
    const raw = h("div", "mono raw");
    raw.textContent = rawSummary(rawInput); // textContent only
    container.appendChild(raw);
  }
}

export function appendNoOptionsHint(container: HTMLElement, options: readonly unknown[]): void {
  if (options.length === 0) {
    const none = h("div", "meta");
    none.textContent = "no options provided";
    container.appendChild(none);
  }
}

export function appendPermissionOptionsRow(
  card: HTMLElement,
  options: readonly { optionId: string; name: string; kind: string }[],
  choices: PermissionChoices,
): void {
  const row = h("div", "opts");
  let primaryAllowOnceUsed = false;
  const classes = options.map((option) => {
    const primary = option.kind === "allow_once" && !primaryAllowOnceUsed;
    if (option.kind === "allow_once") primaryAllowOnceUsed = true;
    return optionClass(option.kind, primary);
  });
  if (choices.kind === "pending") {
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "Permission choices");
    for (const [index, option] of options.entries()) {
      const btn = h("button", classes[index]!);
      btn.textContent = option.name; // verbatim agent text
      btn.title = option.name;
      btn.addEventListener("click", () => {
        if (btn.disabled || choices.answered.has(choices.interactionId)) return; // exactly-once
        choices.answered.add(choices.interactionId);
        row.querySelectorAll("button").forEach((sibling) => { sibling.disabled = true; });
        choices.onAnswer(option.optionId);
      });
      row.appendChild(btn);
    }
  } else {
    for (const [index, option] of options.entries()) {
      const btn = h("button", classes[index]!);
      btn.textContent = option.name;
      btn.title = option.name;
      btn.disabled = true;
      if (choices.chosenOptionId === option.optionId) btn.setAttribute("aria-label", `${option.name} — chosen`);
      row.appendChild(btn);
    }
  }
  card.appendChild(row);
}

export function appendAutoApproval(card: HTMLElement, c: PermissionCardData): void {
  if (c.autoPicked && c.outcome !== "cancelled") {
    const badge = h("span", "badge-auto");
    badge.textContent = "Auto-approved";
    card.appendChild(badge);
  }
  // Provenance is an audit claim — require the auto-pick itself, not
  // just a projected source, and render nothing for an unknown source value.
  if (c.autoPicked && c.autoApprovalSource !== undefined && c.outcome !== "cancelled") {
    const copy = Object.prototype.hasOwnProperty.call(AUTO_APPROVAL_COPY, c.autoApprovalSource)
      ? AUTO_APPROVAL_COPY[c.autoApprovalSource]
      : "";
    if (copy !== "") {
      const source = h("div", "auto-approval-source");
      source.textContent = copy;
      card.appendChild(source);
    }
  }
}

export function appendPermissionBody(
  card: HTMLElement,
  c: PermissionCardData,
  opts: PermissionBodyOptions,
): void {
  if (opts.head !== "none") {
    const refreshed = opts.head === "refreshed";
    const heading = h("div", "card-title");
    heading.textContent = "Agent needs permission";
    card.appendChild(heading);
    // context: title/toolKind, locations, raw input
    const head = h("div", refreshed ? "permission-head" : undefined);
    if (refreshed) {
      // The card reads like a tool row — kind icon, title, no raw
      // protocol kind word ("other") leaking into the interface.
      card.dataset.kind = String(c.toolKind ?? "other");
      head.appendChild(icon(kindIconName(String(c.toolKind ?? "other")), 16));
    }
    const title = h("span", "mono");
    title.textContent = c.title;
    head.appendChild(title);
    if (c.toolKind !== undefined && !refreshed) {
      const kind = h("span", "meta");
      kind.textContent = ` (${c.toolKind})`;
      head.appendChild(kind);
    }
    card.appendChild(head);
  }

  const hasLocations = opts.openLocation !== false && (c.locations?.length ?? 0) > 0;
  const hasRawInput = c.rawInput !== undefined && c.rawInput !== "";
  const appendFacts = (container: HTMLElement): void => {
    if (opts.openLocation !== false) appendLocationButtons(container, c.locations ?? [], opts.onOpenLocation);
    appendRawInput(container, c.rawInput);
    appendNoOptionsHint(container, c.options);
  };
  if (opts.factsInDetails === true) {
    if (hasLocations || hasRawInput || c.options.length === 0) {
      const detail = h("details", "permission-detail");
      const summary = h("summary");
      summary.textContent = "Details";
      detail.appendChild(summary);
      appendFacts(detail);
      card.appendChild(detail);
    }
  } else {
    appendFacts(card);
  }

  appendPermissionOptionsRow(card, c.options, opts.choices);
  if (opts.autoApproval === "settled") appendAutoApproval(card, c);
}
