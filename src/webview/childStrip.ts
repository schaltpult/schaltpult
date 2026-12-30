// The child view's strip and read-only footer as a pure
// render module — build once on activation, patch in place on a live
// `child-facts` message. No vscode import, state in → DOM out, textContent and
// title only. A facts patch never touches [data-role='timeline'] or its scroll position.

import type { ViewMenuAction } from "./bannerControls.js";
import { contextText, contextTitle } from "../presentation/usageText.js";
import type { BreadcrumbCrumb, ChildFactsView } from "../wire/protocol.js";
import type { ChatVisibility } from "./chatVisibility.js";
import type { DisplayModeKind, VisibilityMode } from "../wire/visibilityMode.js";
import { buildVisibilityControls } from "./bannerControls.js";
import { h, setText, setTitle } from "./dom.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";

type DirsView = { cwd?: string; additionalDirectories?: string[] };

type StripCallbacks = {
  onSelect: (crumb: BreadcrumbCrumb) => void;
  onCancel: () => void;
  /** Absent when there is no transcript to review. */
  actions?: readonly ViewMenuAction[];
};

type StripRefs = {
  chatId: string;
  childId: string;
  onSelect: (crumb: BreadcrumbCrumb) => void;
  strip: HTMLElement;
  designation: HTMLElement;
  breadcrumb: HTMLElement;
  notice: HTMLElement;
  banner: HTMLElement;
  gaps: HTMLElement[];
  gapSig: string;
  crumbSig: string;
  cancel: HTMLButtonElement;
  cancelling: HTMLElement;
  confirm: HTMLElement;
  confirmText: HTMLElement;
  confirmStop: HTMLButtonElement;
  confirmKeep: HTMLButtonElement;
  confirmSig: string;
  confirmOpen: boolean;
  /** A confirmed cancel was sent for this episode; no control is offered
   * again until the host reports a new state (pending, or a fresh grant). */
  confirmSent: boolean;
  /** The latest fact set — a dismissal restores controls from it. */
  view: ChildFactsView;
  footer: HTMLElement;
  usage: HTMLElement;
  cost: HTMLElement;
  dirs: HTMLElement;
  disposeControls: () => void;
};

function dirsText(dirs: DirsView): string {
  const cwd = dirs.cwd !== undefined ? dirs.cwd : "inherited working directory";
  const extra = dirs.additionalDirectories?.length ?? 0;
  return extra > 0 ? `${cwd} (+${extra} ${extra === 1 ? "directory" : "directories"})` : cwd;
}

/** The one live strip handle — set by buildChildStrip, cleared by the owning
 * view's teardown (`disposeChildStrip`). */
export function createChildStrip(
  visibility: ChatVisibility,
  root: HTMLElement,
  /** Hears the child pair's user cycles with the resulting mode. */
  onCycle?: (kind: DisplayModeKind, mode: VisibilityMode) => void,
) {
let current: StripRefs | undefined;

/** Drop the strip handle — the owning view is being torn down. */
function disposeChildStrip(): void {
  current?.disposeControls();
  current = undefined;
}

function beforeCancel(r: StripRefs): HTMLElement | null {
  if (r.cancel.parentElement === r.strip) return r.cancel;
  if (r.cancelling.parentElement === r.strip) return r.cancelling;
  if (r.confirm.parentElement === r.strip) return r.confirm;
  return null;
}

function beforeBanner(r: StripRefs): HTMLElement | null {
  return r.gaps[0] ?? beforeCancel(r);
}

function syncBreadcrumb(r: StripRefs, view: ChildFactsView): void {
  // The current-crumb fact joins the key so a fact toggle rebuilds.
  const sig = JSON.stringify([view.breadcrumb.map((c) => [c.label, c.chatId, c.childId ?? ""]), view.currentCrumb === true]);
  if (sig === r.crumbSig) return; // identical labels/links keep their nodes
  r.crumbSig = sig;
  r.breadcrumb.textContent = "";
  view.breadcrumb.forEach((crumb, i) => {
    if (i > 0) {
      const sep = h("span", "sep");
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "›";
      r.breadcrumb.appendChild(sep);
    }
    const link = h("button", "crumb");
    link.dataset.role = "crumb";
    link.type = "button";
    setText(link, crumb.label);
    setTitle(link, crumb.label);
    // The last crumb is the displayed location — browser fact only.
    if (view.currentCrumb === true && i === view.breadcrumb.length - 1) {
      link.setAttribute("aria-current", "true");
    }
    link.addEventListener("click", () => r.onSelect(crumb));
    r.breadcrumb.appendChild(link);
  });
}

function syncBanner(r: StripRefs, view: ChildFactsView): void {
  if (view.historicalBanner === undefined) {
    r.banner.remove();
    return;
  }
  setText(r.banner, view.historicalBanner);
  setTitle(r.banner, view.historicalBanner);
  if (r.banner.parentElement !== r.strip) r.strip.insertBefore(r.banner, beforeBanner(r));
}

function syncGaps(r: StripRefs, view: ChildFactsView): void {
  const lines = view.gapLines ?? [];
  const sig = JSON.stringify(lines);
  if (sig === r.gapSig) return; // identical ordered set is a no-op
  r.gapSig = sig;
  for (const gap of r.gaps) gap.remove();
  r.gaps = lines.map((line) => {
    const el = h("div", "child-historical-gap");
    el.textContent = line;
    return el;
  });
  const anchor = beforeCancel(r);
  for (const gap of r.gaps) r.strip.insertBefore(gap, anchor);
}

function focusTimeline(): void {
  root.querySelector<HTMLElement>("[data-role='timeline']")?.focus?.();
}

function confirmSigOf(fact: NonNullable<ChildFactsView["cancelConfirmation"]>): string {
  return `${fact.prompt}\u0000${fact.confirm}\u0000${fact.keep}`;
}

/** Assign the host strings verbatim — the strip never composes a sentence. */
function applyConfirmCopy(r: StripRefs, fact: NonNullable<ChildFactsView["cancelConfirmation"]>): void {
  setText(r.confirmText, fact.prompt);
  setText(r.confirmStop, fact.confirm);
  setText(r.confirmKeep, fact.keep);
  r.confirmSig = confirmSigOf(fact);
}

/** Close the inline confirmation. `focus` restores where the removed box's
 * focus goes: back to the cancel button, to the timeline, or nowhere. */
function closeConfirm(r: StripRefs, focus: "cancel" | "timeline" | "none"): void {
  const focused = r.confirmOpen && r.confirm.contains(document.activeElement);
  r.confirmOpen = false;
  r.confirm.remove();
  if (!focused) return;
  if (focus === "cancel") {
    // It is not in the document while the question stands in its place.
    if (r.cancel.parentElement !== r.strip) r.strip.insertBefore(r.cancel, beforeCancel(r));
    r.cancel.focus();
  }
  else if (focus === "timeline") focusTimeline();
}

/** The first activation swaps the button for the host-copied confirmation. */
function openConfirm(r: StripRefs): void {
  const fact = r.view.cancelConfirmation;
  if (fact === undefined || r.view.cancelPermitted !== true || r.view.cancelPending === true) return;
  r.confirmOpen = true;
  applyConfirmCopy(r, fact);
  r.cancel.remove();
  if (r.confirm.parentElement !== r.strip) r.strip.insertBefore(r.confirm, beforeCancel(r));
  r.confirmStop.focus();
}

function syncCancel(r: StripRefs, view: ChildFactsView): void {
  r.view = view;
  // Pending or a withheld grant removes every destructive control.
  if (view.cancelPending === true || view.cancelPermitted !== true) {
    const focusedOnCancel = document.activeElement === r.cancel;
    closeConfirm(r, "timeline");
    r.cancel.remove();
    if (focusedOnCancel) focusTimeline();
    // A pending fact or a withdrawn grant ends the confirmed episode, so a
    // later fresh grant may send again.
    r.confirmSent = false;
    return;
  }
  const fact = view.cancelConfirmation;
  if (fact === undefined) {
    // Native payload: no confirmation, the shipped single-activation control.
    closeConfirm(r, "cancel");
    r.confirmSent = false;
    if (r.cancel.parentElement !== r.strip) r.strip.insertBefore(r.cancel, beforeCancel(r));
    return;
  }
  if (r.confirmOpen) {
    if (confirmSigOf(fact) !== r.confirmSig) applyConfirmCopy(r, fact);
    r.cancel.remove();
    if (r.confirm.parentElement !== r.strip) r.strip.insertBefore(r.confirm, beforeCancel(r));
    return;
  }
  if (r.confirmSent) {
    r.cancel.remove(); // awaiting the host's pending fact; offer nothing
    return;
  }
  if (r.cancel.parentElement !== r.strip) r.strip.insertBefore(r.cancel, beforeCancel(r));
}

function syncCancelling(r: StripRefs, view: ChildFactsView): void {
  if (view.cancelPending) {
    if (r.cancelling.parentElement !== r.strip) r.strip.appendChild(r.cancelling);
    return;
  }
  r.cancelling.remove();
}

function syncCost(r: StripRefs, view: ChildFactsView): void {
  if (view.costLine === undefined) {
    r.cost.remove(); // absent field ⇒ element omitted entirely
    return;
  }
  setText(r.cost, view.costLine);
  if (r.cost.parentElement !== r.footer) r.footer.insertBefore(r.cost, r.dirs);
}

function applyTo(r: StripRefs, view: ChildFactsView): void {
  r.strip.classList.toggle("historical", view.historical);
  setText(r.designation, view.designation);
  setTitle(r.designation, view.designation);
  syncBreadcrumb(r, view);
  setText(r.notice, view.pinnedNotice);
  setTitle(r.notice, view.pinnedNotice);
  syncBanner(r, view);
  syncGaps(r, view);
  syncCancel(r, view);
  syncCancelling(r, view);
  const usage = view.usage;
  // A reported record may hold no values; it shows exactly what no report shows.
  const text = usage === null ? "" : contextText(usage);
  setText(r.usage, text === "" ? "Context unavailable" : text);
  const title = usage === null ? "This subagent has not reported usage" : contextTitle(usage);
  setTitle(r.usage, title === "" ? "Context unavailable" : title);
  if (view.usageHistorical && text !== "") setTitle(r.usage, `${r.usage.title} (historical)`);
  syncCost(r, view);
  setText(r.dirs, dirsText(view.dirs));
}

/** Build the strip + footer from an activation view. Ids, classes and child
 * order come from the one field mapping `applyFacts` also patches, so the
 * activation payload and a live patch cannot drift. */
function buildChildStrip(
  view: ChildFactsView & { chatId: string; childId: string },
  cb: StripCallbacks,
): { strip: HTMLElement; footer: HTMLElement } {
  const strip = h("div", "child-strip");
  const line = h("div", "child-strip-line");
  const designation = h("span", "child-designation");
  designation.dataset.role = "child-designation";
  const breadcrumb = h("nav", "child-breadcrumb");
  breadcrumb.dataset.role = "child-breadcrumb";
  breadcrumb.setAttribute("aria-label", "Ancestors");
  line.append(designation, breadcrumb);
  // The child transcript's OWN visibility toggle pair —
  // same builder as the root banner, keyed to the displayed child's scope
  // (root and child modes never bleed). Same visual rules as the root
  // menu button: 24px min-height, 11px axis, flex:none (view-menu-toggle class).
  const pair = buildVisibilityControls(() => ({ chatId: view.chatId, scope: view.childId }), visibility, onCycle, undefined, undefined, cb.actions);
  line.appendChild(pair.span);
  const notice = h("div", "child-notice");
  notice.dataset.role = "child-notice";
  strip.append(line, notice);

  const banner = h("div", "child-historical-banner");
  banner.dataset.role = "child-historical-banner";

  const cancel = h("button", "child-cancel btn-secondary");
  cancel.dataset.role = "child-cancel";
  cancel.type = "button";
  cancel.textContent = COMMAND_COPY["child.stop"].label; // constant label

  const cancelling = h("div", "child-cancelling");
  cancelling.dataset.role = "child-cancelling";
  cancelling.textContent = COMMAND_COPY["child.stop"].progress;

  // The inline confirmation, rendered only when the host
  // supplies the additive browser copy. Every string is assigned from that
  // fact; the stock native payload never attaches this box.
  const confirm = h("div", "child-cancel-confirm");
  confirm.dataset.role = "child-cancel-confirm";
  const confirmText = h("span", "child-cancel-confirm-text");
  confirmText.dataset.role = "child-cancel-confirm-text";
  const confirmStop = h("button", "child-cancel-confirm-stop btn-secondary");
  confirmStop.dataset.role = "child-cancel-confirm-stop";
  confirmStop.type = "button";
  const confirmKeep = h("button", "child-cancel-confirm-keep btn-secondary");
  confirmKeep.dataset.role = "child-cancel-confirm-keep";
  confirmKeep.type = "button";
  confirm.append(confirmText, confirmStop, confirmKeep);

  // The read-only usage/context footer — the child's OWN record and
  // effective directories, displayed independently of the root's.
  const footer = h("div", "child-footer");
  const usage = h("span", "ctx-footer");
  usage.dataset.role = "child-usage";
  const cost = h("span", "ctx-footer");
  cost.dataset.role = "child-cost";
  const dirs = h("span", "ctx-footer");
  dirs.dataset.role = "child-dirs";
  footer.append(usage, dirs);

  const refs: StripRefs = {
    chatId: view.chatId,
    childId: view.childId,
    onSelect: cb.onSelect,
    strip, designation, breadcrumb, notice, banner, gaps: [], gapSig: JSON.stringify([]),
    crumbSig: "", cancel, cancelling,
    confirm, confirmText, confirmStop, confirmKeep, confirmSig: "", confirmOpen: false, confirmSent: false,
    view, footer, usage, cost, dirs, disposeControls: pair.dispose,
  };
  // The cancel control is the single send site either way: with the browser
  // fact it opens the confirmation first; the native payload posts directly.
  cancel.addEventListener("click", () => {
    if (refs.view.cancelConfirmation !== undefined) openConfirm(refs);
    else cb.onCancel();
  });
  confirmStop.addEventListener("click", () => {
    if (!refs.confirmOpen || refs.confirmSent) return;
    const focused = refs.confirm.contains(document.activeElement);
    refs.confirmSent = true;
    refs.confirmOpen = false;
    refs.confirm.remove();
    cb.onCancel();
    // The confirmed send consumes the focused control; the timeline is the
    // stable target until the host reports the outcome.
    if (focused) focusTimeline();
  });
  confirmKeep.addEventListener("click", () => {
    if (!refs.confirmOpen) return;
    closeConfirm(refs, "cancel");
    syncCancel(refs, refs.view);
  });
  confirm.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !refs.confirmOpen) return;
    // The strip consumes Escape before it can reach a wider cancel.
    event.stopPropagation();
    event.preventDefault();
    closeConfirm(refs, "cancel");
    syncCancel(refs, refs.view);
  });
  current = refs;
  applyTo(refs, view);
  return { strip, footer };
}

/** Patch the current strip from a live `child-facts` message. No handle = no
 * activation yet = no-op; a fact set for another chat/child never patches the
 * displayed one; never reads or writes the timeline. */
function applyFacts(m: { chatId: string; childId: string } & ChildFactsView): void {
  if (current === undefined) return;
  if (current.chatId !== m.chatId || current.childId !== m.childId) return;
  applyTo(current, m);
}

/** The host reported a failed outcome for this child (the synchronous
 * cancel send failed): no pending fact will follow, so the confirmed episode
 * ends here and the cancel control returns for a retry. */
function cancelFailed(chatId: string, childId: string): void {
  if (current === undefined) return;
  if (current.chatId !== chatId || current.childId !== childId) return;
  if (!current.confirmSent) return;
  current.confirmSent = false;
  syncCancel(current, current.view);
}

return { buildChildStrip, disposeChildStrip, applyFacts, cancelFailed };
}
