// The chat header cluster out of mountChatView: the state-word class, the
// background indicator text, the header patch and the child-recovery banner.
// Two closure lets live here; no reset is added (matching the mount).

import type { EmitCommand } from "../wire/clientCommands.js";
import type { BackgroundItemView, ChatHeaderView, ChildRecoveryView } from "../wire/protocol.js";
import type { ChatViewState } from "./chatViewState.js";
import { isBadStateWord, isWarnStateWord } from "./stateWord.js";
import { cssEscape } from "./cssEscape.js";
import { h } from "./dom.js";
import { El } from "./chatElements.js";
import { backgroundIndicator, createBackgroundList } from "./backgroundList.js";
import { CHILD_RECOVERY_BANNER_LABEL } from "../presentation/recoveryCopy.js";

type ChatHeaderPort = {
  readonly viewState: ChatViewState;
  byId(id: string): HTMLElement | null;
  /** Late-bound: the options controller that owns the status bar is created after this module. */
  refreshStatusBar(): void;
  readonly emit: EmitCommand;
  scrollToRow(rowId: string): void;
};

export type ChatHeaderFields = Pick<ChatHeaderView, "title" | "agent" | "directoryLabel" | "directory" | "stateWord">;

export type ChatHeaderHandle = {
  patchHeader(header: ChatHeaderView): void;
  /** Write the banner fields present in `view`; the initial build and partial frames use this. */
  patchHeaderFields(view: Partial<ChatHeaderFields>): void;
  setBannerTitle(title: string): void;
  setBannerState(word: string): void;
  setBannerBackground(text: string | undefined, items: readonly BackgroundItemView[] | undefined): void;
  toggleBackgroundList(opener: HTMLElement): void;
  backgroundText(): string;
  revealRow(rowId: string, terminalId?: string): boolean;
  disposeChildRecovery(): void;
  applyChildRecovery(m: ChildRecoveryView): void;
};

export function createChatHeader(port: ChatHeaderPort): ChatHeaderHandle {
  const { viewState, byId, refreshStatusBar } = port;

/** The recovery banner the host's frame created — null until
 * the first non-none frame, and it dies with the child shell. */
let childRecoveryBanner: HTMLElement | null = null;
/** v2: the latest host-built background indicator text. */
let chatBackgroundText = "";

/** Floor: state word is always text, colored via theme tokens. The
 * shared projection capitalizes (PRIMARY_STATE_LABELS); compare lowered. */
function stateSpanClass(word: string): string {
  const w = word.toLowerCase();
  if (isBadStateWord(w)) return "state bad";
  if (isWarnStateWord(w)) return "state warn";
  return "state";
}

/** Unfold a row and bring it, or a terminal in it, into view; false when it is not shown. */
function revealRow(rowId: string, terminalId?: string): boolean {
  const row = viewState.handles.timelineView?.revealRow(rowId);
  if (row === undefined) return false;
  port.scrollToRow(rowId);
  // An unfolded row can be taller than the view: aim at the terminal itself.
  if (terminalId !== undefined) row.querySelector(`[data-terminal-id="${cssEscape(terminalId)}"]`)?.scrollIntoView({ block: "center" });
  return true;
}

const backgroundList = createBackgroundList({
  host: () => byId(El.App),
  revealRow,
  openChild: (childId) => port.emit("child/select", { chatId: viewState.session.currentChatId, childId }),
  stop: (rowId) => port.emit("tool/cancel-item", { chatId: viewState.session.currentChatId, toolRowId: rowId }),
  openerFor: (role) => byId(role),
});

/** v2: the background count sits next to the state word and opens the list. */
function setBannerBackground(text: string | undefined, items: readonly BackgroundItemView[] | undefined): void {
  const value = text ?? "";
  const previous = chatBackgroundText;
  chatBackgroundText = value;
  // v1 never changes this field, so the extra status-bar sync stays v2-only.
  if (value !== previous) refreshStatusBar();
  const current = byId("banner-background");
  if (value.length === 0) {
    current?.remove();
    backgroundList.update([]);
    return;
  }
  if (current != null) current.textContent = value;
  else byId("banner-state")?.after(backgroundIndicator("banner-background", value, backgroundList.toggle));
  backgroundList.update(items ?? []);
}

// The banner's DOM attributes are written only here: the title SPAN (never the
// #banner-title flex container, which also holds #banner-controls), the agent,
// the directory and the state word.
function setBannerTitle(title: string): void {
  const el = byId("banner-title-text");
  if (!el) return;
  el.textContent = title;
  el.title = title;
}

function setBannerState(word: string): void {
  const el = byId("banner-state");
  if (!el) return;
  el.className = stateSpanClass(word);
  el.textContent = word;
  el.title = word;
}

function patchHeaderFields(view: Partial<ChatHeaderFields>): void {
  if (view.title !== undefined) setBannerTitle(view.title);
  if (view.agent !== undefined) {
    const el = byId("banner-agent");
    if (el) {
      el.textContent = view.agent;
      el.title = view.agent;
    }
  }
  if (view.directoryLabel !== undefined || view.directory !== undefined) {
    const el = byId("banner-dir");
    if (el) {
      if (view.directoryLabel !== undefined) el.textContent = view.directoryLabel;
      if (view.directory !== undefined) {
        el.title = view.directory;
        el.setAttribute("aria-label", view.directory);
      }
    }
  }
  if (view.stateWord !== undefined) setBannerState(view.stateWord);
}

/** Patch the mounted header's projection text in place. */
function patchHeader(header: ChatHeaderView): void {
  patchHeaderFields({ title: header.title, agent: header.agent });
  viewState.session.sessionAgentName = header.agent;
  viewState.handles.timelineView?.refreshEmpty();
  patchHeaderFields({
    directoryLabel: header.directoryLabel,
    directory: header.directory,
    stateWord: header.stateWord,
  });
  setBannerBackground(header.backgroundText, header.backgroundItems);
  if (header.forkOffered !== undefined) viewState.handles.visibilityControls?.setForkOffered(header.forkOffered);
  if (header.account !== undefined) viewState.handles.visibilityControls?.setAccount(header.account);
}

/** The restricted child
 * shell — one header-strip line (designation + breadcrumb), the pinned
 * parent-assignment notice, the capability-gated Cancel, and the timeline.
 * The composer, attachments, queue, slash, options and status bar are
 * PHYSICALLY OMITTED (no disabled ghost chrome). */
/** Drop the recovery banner with its child shell. */
function disposeChildRecovery(): void {
  childRecoveryBanner = null;
  viewState.handles.childRecoveryAnchor = null;
}

/** The host-composed recovery sentence in
 * one inert labelled group between the strip and the middle region. Created
 * only on a non-none frame; `none` hides and clears it in place. The sentence
 * is written with textContent only and the element has no children. */
function applyChildRecovery(m: ChildRecoveryView): void {
  if (m.kind === "none") {
    if (childRecoveryBanner === null) return;
    childRecoveryBanner.hidden = true;
    if (childRecoveryBanner.textContent !== "") childRecoveryBanner.textContent = "";
    return;
  }
  if (childRecoveryBanner === null) {
    const banner = h("div", "child-recovery-banner");
    banner.id = "child-recovery-banner";
    banner.setAttribute("role", "group");
    banner.setAttribute("aria-label", CHILD_RECOVERY_BANNER_LABEL);
    childRecoveryBanner = banner;
    const app = byId(El.App)!;
    // The anchor is the child shell's middle region; a missing one (defensive)
    // appends, never throws.
    if (viewState.handles.childRecoveryAnchor !== null && viewState.handles.childRecoveryAnchor.parentElement === app) app.insertBefore(banner, viewState.handles.childRecoveryAnchor);
    else app.appendChild(banner);
  }
  childRecoveryBanner.hidden = false;
  if (childRecoveryBanner.textContent !== m.text) childRecoveryBanner.textContent = m.text;
}

  return {
    patchHeader,
    patchHeaderFields,
    setBannerTitle,
    setBannerState,
    setBannerBackground,
    toggleBackgroundList: backgroundList.toggle,
    backgroundText: () => chatBackgroundText,
    revealRow,
    disposeChildRecovery,
    applyChildRecovery,
  };
}
