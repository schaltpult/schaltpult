// The chat header cluster out of mountChatView: the state-word class, the
// background indicator text, the header patch and the child-recovery banner.
// Two closure lets live here; no reset is added (matching the mount).

import type { BackgroundItemView, ChatHeaderView, ChildRecoveryView } from "../wire/protocol.js";
import type { InteractionCapabilities } from "./interactionForms.js";
import type { ChatViewState } from "./chatViewState.js";
import { isBadStateWord, isWarnStateWord } from "./stateWord.js";
import { cssEscape } from "./cssEscape.js";
import { h } from "./dom.js";
import { El } from "./chatElements.js";
import { backgroundIndicator, createBackgroundList } from "./backgroundList.js";

export type ChatHeaderPort = {
  readonly viewState: ChatViewState;
  readonly capabilities: InteractionCapabilities;
  byId(id: string): HTMLElement | null;
  /** Late-bound: the options controller that owns the status bar is created after this module. */
  refreshStatusBar(): void;
  emit(command: string, payload: Record<string, unknown>): void;
  scrollToRow(rowId: string): void;
};

export type ChatHeaderHandle = {
  patchHeader(header: ChatHeaderView): void;
  applyBackground(text: string | undefined, items: readonly BackgroundItemView[] | undefined): void;
  toggleBackgroundList(opener: HTMLElement): void;
  backgroundText(): string;
  revealRow(rowId: string, terminalId?: string): boolean;
  disposeChildRecovery(): void;
  applyChildRecovery(m: ChildRecoveryView): void;
  stateSpanClass(word: string): string;
};

export function createChatHeader(port: ChatHeaderPort): ChatHeaderHandle {
  const { viewState, capabilities, byId, refreshStatusBar } = port;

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
function applyBackground(text: string | undefined, items: readonly BackgroundItemView[] | undefined): void {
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

/** Patch the mounted header's projection text in place. */
function patchHeader(header: ChatHeaderView): void {
  // The patcher writes the title SPAN — never the #banner-title flex
  // container, which now also holds #banner-controls.
  const title = byId("banner-title-text");
  if (title) {
    title.textContent = header.title;
    title.title = header.title;
  }
  const agent = byId("banner-agent");
  if (agent) {
    agent.textContent = header.agent;
    agent.title = header.agent;
  }
  viewState.session.sessionAgentName = header.agent;
  if (capabilities.presentation === "refreshed") viewState.handles.timelineView?.refreshEmpty();
  const dir = byId("banner-dir");
  if (dir) {
    dir.textContent = header.directoryLabel;
    dir.title = header.directory;
    dir.setAttribute("aria-label", header.directory);
  }
  const state = byId("banner-state");
  if (state) {
    state.className = stateSpanClass(header.stateWord);
    state.textContent = header.stateWord;
    state.title = header.stateWord;
  }
  applyBackground(header.backgroundText, header.backgroundItems);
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
    banner.setAttribute("aria-label", "Subagent recovery");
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
    applyBackground,
    toggleBackgroundList: backgroundList.toggle,
    backgroundText: () => chatBackgroundText,
    revealRow,
    disposeChildRecovery,
    applyChildRecovery,
    stateSpanClass,
  };
}
