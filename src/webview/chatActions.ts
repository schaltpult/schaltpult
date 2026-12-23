// What the View menu and the keys do with the displayed transcript, in the web
// app and in VS Code: jump between your messages, search earlier ones, save
// the chat. One place, so both hosts offer the same.

import { hasMessages, chatMarkdown, markdownFileName, SAVE_MARKDOWN_COPY } from "../presentation/chatMarkdown.js";
import { REVIEW_COPY } from "../presentation/changeReview.js";
import { PROMPT_SEARCH_COPY } from "../presentation/promptSearch.js";
import type { ViewMenuAction } from "./bannerControls.js";
import type { ChatViewState } from "./chatViewState.js";
import type { InteractionCapabilities } from "./interactionForms.js";
import { isImeComposing } from "./ime.js";

export function jumpToMessage(viewState: ChatViewState, direction: "previous" | "next"): void {
  viewState.handles.reviewPanel?.close();
  viewState.handles.promptSearch?.close();
  viewState.handles.timelineView?.jumpToMessage(direction);
}

export function openReview(viewState: ChatViewState): void {
  viewState.handles.promptSearch?.close();
  viewState.handles.reviewPanel?.open();
}

export function openPromptSearch(viewState: ChatViewState): void {
  if (viewState.handles.promptSearch === null) return;
  viewState.handles.reviewPanel?.close();
  viewState.handles.promptSearch.open();
}

export const reviewAction = (viewState: ChatViewState): ViewMenuAction => ({
  role: "review-changes", label: REVIEW_COPY.action, help: "Every file this chat's tools changed, with the diffs",
  opens: true, run: () => openReview(viewState),
});

/** The items of a root chat; a subagent offers only its changes. */
export function chatMenuActions(ctx: {
  viewState: ChatViewState;
  capabilities: InteractionCapabilities;
  emit(command: string, extra?: Record<string, unknown>): void;
}, chatId: string): ViewMenuAction[] {
  const { viewState, capabilities } = ctx;
  const items = (): readonly object[] => viewState.handles.timelineView?.items() ?? [];
  return [
    reviewAction(viewState),
    { role: "previous-message", label: "Your previous message", help: "Alt+Up", run: () => jumpToMessage(viewState, "previous") },
    { role: "next-message", label: "Your next message", help: "Alt+Down", run: () => jumpToMessage(viewState, "next") },
    {
      role: "search-prompts", label: PROMPT_SEARCH_COPY.action, opens: true, run: () => openPromptSearch(viewState),
      help: capabilities.promptSearchKey === true ? `${PROMPT_SEARCH_COPY.help} (Alt+R)` : PROMPT_SEARCH_COPY.help,
    },
    {
      role: "save-markdown", label: SAVE_MARKDOWN_COPY.action, help: SAVE_MARKDOWN_COPY.help,
      run: () => {
        // VS Code saves on the host, which has the same rows and the dialog.
        if (capabilities.saveText === undefined) ctx.emit("chat/save-markdown", { chatId });
        else if (hasMessages(items())) {
          const { bannerText: title, sessionAgentName: agent } = viewState.session;
          capabilities.saveText(markdownFileName(title), chatMarkdown(items(), { title, agent }));
        }
      },
    },
    ...(capabilities.messageEditor === true ? [{
      role: "edit-message", label: "Write in an editor tab…", help: "Saving the tab puts the text into the message box", opens: true,
      run: () => ctx.emit("chat/edit-message", { chatId, text: viewState.compose.handle?.input.value ?? "" }),
    }] : []),
  ];
}

const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform ?? "");

/** Alt+Up and Alt+Down go through your messages, Alt+R searches the earlier ones. */
export function handleChatKey(viewState: ChatViewState, capabilities: InteractionCapabilities, event: KeyboardEvent): void {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented || isImeComposing(event)) return;
  if (viewState.handles.timelineView === null) return;
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    const field = event.target as Partial<HTMLTextAreaElement> | null;
    // On a Mac these keys move the caret by a paragraph.
    if (isMac() && typeof field?.value === "string" && field.value !== "") return;
    event.preventDefault();
    jumpToMessage(viewState, event.key === "ArrowUp" ? "previous" : "next");
  } else if (event.code === "KeyR" && capabilities.promptSearchKey === true && viewState.handles.promptSearch !== null) {
    event.preventDefault(); // by position: Option+R types a character on a Mac
    openPromptSearch(viewState);
  }
}
