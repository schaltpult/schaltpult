// "This chat", the second tab of the right column beside Files.

import type { ClientCommand } from "../../wire/clientCommands.js";
import type { CardSummary } from "../../agentOverview/contract.js";
import { createChatFeed } from "../../client/chatFeed.js";
import { chatSidebar, SIDEBAR_COPY, type SidebarTarget } from "../../client/chatSidebar.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import { fieldsOf } from "../../util/guards.js";
import { el } from "../../webview/dom.js";
import { icon } from "../../webview/icons.js";
import { isImeComposing } from "../../webview/ime.js";
import { pressed } from "../../webview/shortcuts.js";
import type { HostMessage } from "../../wire/protocol.js";
import type { AppearanceStorage } from "../appearance.js";
import { createChatSidebarView } from "../chatSidebarView.js";
import { isNarrow, type RightTab, type ShellController } from "../shell.js";
import type { FilesFeature } from "./filesFeature.js";

/** Present while the user keeps the tab open in this browser. */
export const CHAT_SIDEBAR_STORAGE_KEY = "schaltpult.chatSidebar";

export type ChatSidebarFeatureCtx = {
  readonly signal: AbortSignal;
  readonly shell: ShellController;
  readonly session: Pick<ViewSessionState, "currentChatId">;
  readonly files: Pick<FilesFeature, "open" | "refresh" | "openInDrawer" | "leaveTab">;
  readonly storage: AppearanceStorage | undefined;
  card(chatId: string): CardSummary | undefined;
  branch(): string | undefined;
  /** Unfold a row of the conversation and go to it; false when it is not shown. */
  goToRow(rowId: string, terminalId?: string): boolean;
  closeDrawer(): void;
  postToHost(message: ClientCommand): void;
};

export type ChatSidebarFeature = {
  noteFrame(frame: Record<string, unknown>): void;
  /** The chat's card, its project's branch or the displayed chat changed. */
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

  const panel = el("div", "chat-sidebar");
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-label", SIDEBAR_COPY.title);
  panel.tabIndex = -1;
  const head = el("div", "chat-sidebar-bar", "region-head");
  const close = el("button", "chat-sidebar-close", "acp-icon-btn");
  close.type = "button";
  close.title = `Close ${SIDEBAR_COPY.title}`;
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
  const buttons: Readonly<Record<RightTab, HTMLButtonElement>> = { chat: tab("chat", SIDEBAR_COPY.title), files: tab("files", "Files") };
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
    if (target.kind === "child") {
      const { currentChatId: chatId } = session;
      if (chatId !== undefined) ctx.postToHost({ command: "child/select", chatId, childId: target.childId });
    } else if (!ctx.goToRow(target.rowId, target.terminalId)) {
      view.note(SIDEBAR_COPY.gone);
      return;
    }
    if (!covered) return;
    if (shell.drawerKey() === "files") ctx.closeDrawer();
    else shell.setFiles(false);
    // A row cannot be scrolled to while the conversation has no place.
    if (target.kind === "row") ctx.goToRow(target.rowId, target.terminalId);
  }

  function render(): void {
    const { currentChatId } = session;
    const shown = shell.rightShows("chat") && currentChatId !== undefined && feed.model.session.currentChatId === currentChatId;
    const content = shown ? chatSidebar(feed, ctx.card(currentChatId), ctx.branch()) : undefined;
    // Listed once: here, or above the message box otherwise.
    document.body.toggleAttribute("data-queue-beside", content?.queue !== undefined && !shell.rightCoversChat());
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
    try {
      if (isOpen) ctx.storage?.setItem(CHAT_SIDEBAR_STORAGE_KEY, "open");
      else ctx.storage?.removeItem(CHAT_SIDEBAR_STORAGE_KEY);
    } catch { /* storage is a hint only */ }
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

  let wanted = false;
  try { wanted = ctx.storage?.getItem(CHAT_SIDEBAR_STORAGE_KEY) === "open"; } catch { /* the default */ }
  if (wanted && !isNarrow()) {
    shell.setRightTab("chat");
    shell.setFiles(true);
  }
  placeTabs();
  render();

  return {
    noteFrame(frame) {
      const kept = withoutOtherRows(frame as HostMessage);
      if (kept === undefined) return;
      if (feed.apply(kept).kind !== "none" || kept.t !== "op") refresh();
    },
    refresh,
    rightChanged,
  };
}
