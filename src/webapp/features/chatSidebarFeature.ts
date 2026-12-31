// "This chat", the second tab of the right column beside Files.

import type { CardSummary } from "../../agentOverview/contract.js";
import { createChatFeed } from "../../client/chatFeed.js";
import {
  chatSidebar,
  type SidebarTarget,
} from "../../client/chatSidebar.js";
import { COMMAND_COPY, SHARED_TERMS } from "../../presentation/commandCopy.js";
import { fieldsOf } from "../../util/guards.js";
import { el } from "../../webview/dom.js";
import { icon } from "../../webview/icons.js";
import { isImeComposing } from "../../webview/ime.js";
import { pressed } from "../../webview/shortcuts.js";
import type { GitStatus } from "../../wire/gitView.js";
import type { HostMessage } from "../../wire/protocol.js";
import type { AppearanceStorage } from "../appearance.js";
import { readFlag, writeFlag } from "../safeStorage.js";
import { createChatSidebarView } from "../chatSidebarView.js";
import { createFoldStore, type FoldStore } from "../foldStorage.js";
import { isNarrow, viewportWidth } from "../viewport.js";
import type { RightTab } from "../shell.js";
import { rightColumnOpensByDefault } from "../shellSplit.js";
import type { FilesFeature } from "./filesFeature.js";
import type { ShellSessionPort, HostPort } from "../featurePorts.js";

/** Present while the user keeps the tab open in this browser. */
export const CHAT_SIDEBAR_STORAGE_KEY = "schaltpult.chatSidebar";

type ChatSidebarFeatureCtx = ShellSessionPort & HostPort & {
  readonly signal: AbortSignal;
  readonly files: Pick<FilesFeature, "open" | "refresh" | "openInDrawer" | "leaveTab">;
  readonly storage: AppearanceStorage | undefined;
  /** The one fold set shared with the left panes; absent: this feature owns it. */
  readonly foldStore?: FoldStore;
  card(chatId: string): CardSummary | undefined;
  branch(): string | undefined;
  git(): GitStatus | undefined;
  /** Show "Uncommitted changes" over the conversation, at one file or at all of them. */
  openChanges(path?: string): void;
  /** Unfold a row of the conversation and go to it; false when it is not shown. */
  goToRow(rowId: string, terminalId?: string): boolean;
  closeDrawer(): void;
};

export type ChatSidebarFeature = {
  noteFrame(frame: Record<string, unknown>): void;
  /** The chat's card, its project's branch or git state, or the displayed chat changed. */
  refresh(): void;
  rightChanged(): void;
};

/** Only plans are kept of the conversation, which the chat view holds already. */
function withoutOtherRows(frame: HostMessage): HostMessage | undefined {
  if (frame.t === "snapshot") return { ...frame, items: frame.items.filter(item => fieldsOf(item).type === "plan") };
  if (frame.t === "op" && frame.op.kind === "append" && fieldsOf(frame.op.item).type !== "plan") return undefined;
  return frame;
}

export function createChatSidebarFeature(ctx: ChatSidebarFeatureCtx): ChatSidebarFeature {
  const { shell, session } = ctx;
  const { files: region } = shell.regions;
  const feed = createChatFeed();
  let scheduled = false;
  const store = ctx.foldStore ?? createFoldStore(ctx.storage);
  const folds = (): ReadonlySet<string> => store.current();

  const panel = el("div", "chat-sidebar");
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-label", SHARED_TERMS.thisChat);
  panel.tabIndex = -1;
  const head = el("div", "chat-sidebar-bar", "region-head");
  const close = el("button", "chat-sidebar-close", "acp-icon-btn");
  close.type = "button";
  close.title = SHARED_TERMS.closeLabel({ label: SHARED_TERMS.thisChat });
  close.setAttribute("aria-label", close.title);
  close.append(icon("x", 16));
  head.append(close);
  region.append(head, panel);
  /** The forms of a queued message are above the message box; an open one shows itself there. */
  const pressInQueue = (kind: "queue-edit" | "queue-show", id: string): void => {
    [...document.querySelectorAll<HTMLElement>(`#app [data-role='queue-preview'] .${kind}`)].find(node => node.dataset.queueId === id)?.click();
  };
  const view = createChatSidebarView(panel, {
    onQueue: run => {
      const { currentChatId: chatId } = session;
      if (chatId === undefined) return;
      if ("edit" in run) pressInQueue("queue-edit", run.edit);
      else ctx.postToHost({ ...run, chatId });
    },
    onShowQueued: id => pressInQueue("queue-show", id),
    onOpen: open,
    onStop: toolRowId => {
      const { currentChatId: chatId } = session;
      if (chatId !== undefined) ctx.postToHost({ command: "tool/cancel-item", chatId, toolRowId });
    },
    folded: folds,
    onToggleFold: id => {
      store.toggle(id);
      render();
    },
  });

  /** One pair of tabs, in the title bar of whichever pane is shown. */
  const tabs = el("div", "right-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Right column");
  const tab = (id: RightTab, label: string): HTMLButtonElement => {
    const node = el("button", `right-tab-${id}`, "right-tab");
    node.type = "button";
    node.textContent = label;
    node.setAttribute("role", "tab");
    node.addEventListener("click", () => choose(id));
    return node;
  };
  const buttons: Readonly<Record<RightTab, HTMLButtonElement>> = { chat: tab("chat", SHARED_TERMS.thisChat), files: tab("files", COMMAND_COPY["panel.files"].label) };
  tabs.append(buttons.chat, buttons.files);
  tabs.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    choose(shell.rightTab() === "chat" ? "files" : "chat");
  });

  function choose(id: RightTab): void {
    if (id === shell.rightTab()) return;
    if (id === "chat") shell.setRightTab("chat");
    else if (shell.drawerKey() === "files") {
      shell.setRightTab("files");
      ctx.files.openInDrawer();
    } else {
      ctx.files.open();
      ctx.files.refresh();
    }
    buttons[id].focus();
  }

  function placeTabs(): void {
    const shown = shell.rightTab();
    for (const id of ["chat", "files"] as const) {
      buttons[id].setAttribute("aria-selected", String(id === shown));
      buttons[id].tabIndex = id === shown ? 0 : -1;
    }
    const bar = shown === "chat" ? head : region.querySelector("#files-head");
    if (bar !== null && tabs.parentElement !== bar) bar.prepend(tabs);
  }

  function open(target: SidebarTarget): void {
    const covered = shell.rightCoversChat();
    const uncover = (): void => {
      if (!covered) return;
      if (shell.drawerKey() === "files") ctx.closeDrawer();
      else shell.setFiles(false);
    };
    if (target.kind === "changes") {
      // The page takes the focus, so the conversation has to be there first.
      uncover();
      ctx.openChanges(target.path);
      return;
    }
    if (target.kind === "child") {
      const { currentChatId: chatId } = session;
      if (chatId !== undefined) ctx.postToHost({ command: "child/select", chatId, childId: target.childId });
    } else if (!ctx.goToRow(target.rowId, target.terminalId)) {
      view.note(SHARED_TERMS.sidebar.gone);
      return;
    }
    uncover();
    // A row cannot be scrolled to while the conversation has no place.
    if (covered && target.kind === "row") ctx.goToRow(target.rowId, target.terminalId);
  }

  function render(): void {
    const { currentChatId } = session;
    const shown = shell.rightShows("chat") && currentChatId !== undefined && feed.model.session.currentChatId === currentChatId;
    const content = shown ? chatSidebar(feed, ctx.card(currentChatId), ctx.branch(), ctx.git()) : undefined;
    // Listed once: here, or above the message box otherwise.
    document.body.toggleAttribute("data-queue-beside", content?.queue !== undefined && !folds().has("queue") && !shell.rightCoversChat());
    if (shell.rightShows("chat")) view.update(content);
  }

  function refresh(): void {
    if (scheduled || !shell.rightShows("chat")) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (!ctx.signal.aborted) render();
    });
  }

  function remember(isOpen: boolean): void {
    writeFlag(ctx.storage, CHAT_SIDEBAR_STORAGE_KEY, isOpen, "open");
  }

  function rightChanged(): void {
    placeTabs();
    if (shell.rightTab() === "chat") ctx.files.leaveTab();
    // The drawer of a narrow window is open for the moment only.
    if (!isNarrow()) {
      const isOpen = shell.sizes().filesOpen;
      if (!isOpen || shell.rightTab() === "chat") remember(isOpen);
    }
    render();
  }

  close.addEventListener("click", () => {
    shell.setFiles(false);
    shell.regions.sidebarToggle.focus();
  });
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || isImeComposing(event) || !pressed("chatSidebar", event)) return;
    // Another drawer or dialog is on top.
    if (document.querySelector("[aria-modal='true']")?.checkVisibility() === true && shell.drawerKey() !== "files") return;
    event.preventDefault();
    shell.toggleRight("chat");
  }, { signal: ctx.signal });

  /** The column waits for the first conversation, so a start page opens without an empty panel. */
  let initialColumnApplied = false;
  function applyInitialColumn(): void {
    if (initialColumnApplied) return;
    initialColumnApplied = true;
    if (isNarrow() || shell.sizes().filesOpen) return;
    const storedOpen = readFlag(ctx.storage, CHAT_SIDEBAR_STORAGE_KEY, "open");
    if (!storedOpen && !rightColumnOpensByDefault(shell.sizes(), viewportWidth())) return;
    shell.setRightTab("chat");
    shell.setFiles(true);
  }
  placeTabs();
  render();

  return {
    noteFrame(frame) {
      const kept = withoutOtherRows(frame as HostMessage);
      if (kept === undefined) return;
      const applied = feed.apply(kept);
      if (feed.model.session.currentChatId !== undefined) applyInitialColumn();
      if (applied.kind !== "none" || kept.t !== "op") refresh();
    },
    refresh,
    rightChanged,
  };
}
