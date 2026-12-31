// What the View menu and the keys do with the displayed transcript, in the web
// app and in VS Code: jump between your messages, search earlier ones, save
// the chat. One place, so both hosts offer the same.

import type { EmitCommand } from "../wire/clientCommands.js";
import { MESSAGE_CAP } from "../client/composerSubmission.js";
import { hasMessages, chatMarkdown, markdownFileName, SAVE_MARKDOWN_COPY } from "../presentation/chatMarkdown.js";
import { COMMAND_COPY, surfaceLabel, withEllipsis } from "../presentation/commandCopy.js";
import { OWN_PROMPTS_COPY } from "../presentation/ownPrompts.js";
import { PROMPT_SEARCH_COPY } from "../presentation/promptSearch.js";
import { SAVED_PROMPTS_COPY } from "../presentation/savedPromptsView.js";
import { WORKTREES_COPY } from "../presentation/worktrees.js";
import { CONTINUE_WITH_COPY } from "../presentation/continueWith.js";
import type { ViewMenuAction } from "./bannerControls.js";
import type { ChatViewState } from "./chatViewState.js";
import type { InteractionCapabilities } from "./capabilities.js";
import { isImeComposing } from "./ime.js";
import { keyText, onMac, pressed } from "./shortcuts.js";

/** At most one panel covers the transcript, and none covers the find bar. */
function closePanels(viewState: ChatViewState): void {
  viewState.handles.reviewPanel?.close();
  viewState.handles.uncommitted?.close();
  viewState.handles.worktrees?.close();
  viewState.handles.promptSearch?.close();
  viewState.handles.savedPrompts?.close();
  viewState.handles.continueWith?.close();
  viewState.handles.ownPrompts?.close();
  viewState.handles.findBar?.close();
}

export function jumpToMessage(viewState: ChatViewState, direction: "previous" | "next"): void {
  closePanels(viewState);
  viewState.handles.timelineView?.jumpToMessage(direction);
}

export function openReview(viewState: ChatViewState): void {
  if (viewState.handles.reviewPanel?.isOpen() !== true) closePanels(viewState);
  viewState.handles.reviewPanel?.open();
}

export function openUncommitted(viewState: ChatViewState, path?: string): void {
  if (viewState.handles.uncommitted === null) return;
  if (!viewState.handles.uncommitted.isOpen()) closePanels(viewState);
  viewState.handles.uncommitted.open(path);
}

export function openWorktrees(viewState: ChatViewState): void {
  if (viewState.handles.worktrees === null) return;
  if (!viewState.handles.worktrees.isOpen()) closePanels(viewState);
  viewState.handles.worktrees.open();
}

export function openPromptSearch(viewState: ChatViewState): void {
  if (viewState.handles.promptSearch === null) return;
  if (!viewState.handles.promptSearch.isOpen()) closePanels(viewState);
  viewState.handles.promptSearch.open();
}

export function openSavedPrompts(viewState: ChatViewState): void {
  if (viewState.handles.savedPrompts === null) return;
  if (!viewState.handles.savedPrompts.isOpen()) closePanels(viewState);
  viewState.handles.savedPrompts.open();
}

export function openContinueWith(viewState: ChatViewState): void {
  if (viewState.handles.continueWith === null) return;
  if (!viewState.handles.continueWith.isOpen()) closePanels(viewState);
  viewState.handles.continueWith.open();
}

export function openOwnPrompts(viewState: ChatViewState): void {
  if (viewState.handles.ownPrompts === null) return;
  if (!viewState.handles.ownPrompts.isOpen()) closePanels(viewState);
  viewState.handles.ownPrompts.open();
}

export function openFind(viewState: ChatViewState): void {
  if (viewState.handles.findBar === null) return;
  if (!viewState.handles.findBar.isOpen()) closePanels(viewState);
  viewState.handles.findBar.open();
}

export const findAction = (viewState: ChatViewState): ViewMenuAction => ({
  role: "find-in-chat", label: withEllipsis(COMMAND_COPY["transcript.find"].label), help: COMMAND_COPY["transcript.find"].help({ key: keyText("findInChat") }),
  opens: true, run: () => openFind(viewState),
});

export const reviewAction = (viewState: ChatViewState): ViewMenuAction => ({
  role: "review-changes", label: COMMAND_COPY["transcript.reviewChanges"].label, help: COMMAND_COPY["transcript.reviewChanges"].help,
  opens: true, run: () => openReview(viewState),
});

/** The items of a root chat; a subagent offers only the search and its changes. */
export function chatMenuActions(ctx: {
  viewState: ChatViewState;
  capabilities: InteractionCapabilities;
  readonly emit: EmitCommand;
}, chatId: string): ViewMenuAction[] {
  const { viewState, capabilities } = ctx;
  const items = (): readonly object[] => viewState.handles.timelineView?.items() ?? [];
  return [
    findAction(viewState),
    reviewAction(viewState),
    ...(capabilities.uncommitted === undefined ? [] : [{
      role: "uncommitted-changes", label: COMMAND_COPY["transcript.uncommittedChanges"].label, help: COMMAND_COPY["transcript.uncommittedChanges"].help,
      opens: true, offer: { now: capabilities.uncommitted.offered, subscribe: capabilities.uncommitted.subscribe },
      run: () => openUncommitted(viewState),
    }]),
    ...(capabilities.worktrees === undefined ? [] : [{
      role: "worktrees", label: WORKTREES_COPY.title, help: WORKTREES_COPY.help, opens: true,
      offer: { now: capabilities.worktrees.offered, subscribe: capabilities.worktrees.subscribe },
      run: () => openWorktrees(viewState),
    }]),
    { role: "previous-message", label: COMMAND_COPY["transcript.previousMessage"].label, help: keyText("previousMessage"), run: () => jumpToMessage(viewState, "previous") },
    { role: "next-message", label: COMMAND_COPY["transcript.nextMessage"].label, help: keyText("nextMessage"), run: () => jumpToMessage(viewState, "next") },
    { role: "own-prompts", label: OWN_PROMPTS_COPY.action, help: COMMAND_COPY["transcript.ownMessages"].help({ key: keyText("ownPrompts") }), opens: true, run: () => openOwnPrompts(viewState) },
    {
      role: "search-prompts", label: withEllipsis(PROMPT_SEARCH_COPY.action), opens: true, run: () => openPromptSearch(viewState),
      help: capabilities.promptSearchKey === true
        ? COMMAND_COPY["transcript.searchEarlier"].help({ key: keyText("earlierPrompts") })
        : COMMAND_COPY["transcript.searchEarlier"].help({}),
    },
    { role: "saved-prompts", label: SAVED_PROMPTS_COPY.action, help: SAVED_PROMPTS_COPY.help, opens: true, run: () => openSavedPrompts(viewState) },
    {
      role: "continue-with", label: CONTINUE_WITH_COPY.action, help: CONTINUE_WITH_COPY.help, opens: true,
      run: () => { if (hasMessages(items())) openContinueWith(viewState); },
    },
    {
      role: "save-markdown", label: withEllipsis(SAVE_MARKDOWN_COPY.action), help: SAVE_MARKDOWN_COPY.help,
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
      role: "edit-message", label: surfaceLabel("transcript.writeInEditor", "vscode"), help: COMMAND_COPY["transcript.writeInEditor"].help, opens: true,
      run: () => {
        const composer = viewState.compose.handle;
        const text = composer?.input.value ?? "";
        if (text.length > MESSAGE_CAP) composer?.showPasteRefusal("Shorten the message before you write it in an editor tab.");
        else ctx.emit("chat/edit-message", { chatId, text });
      },
    }] : []),
  ];
}

/** The keys of the group "In the chat" (`shortcuts.ts`). */
export function handleChatKey(viewState: ChatViewState, capabilities: InteractionCapabilities, event: KeyboardEvent): void {
  if (event.defaultPrevented || isImeComposing(event)) return;
  if (viewState.handles.timelineView === null) return;
  const previous = pressed("previousMessage", event);
  if (previous || pressed("nextMessage", event)) {
    const field = event.target as Partial<HTMLTextAreaElement> | null;
    // On a Mac these keys move the caret by a paragraph.
    if (onMac() && typeof field?.value === "string" && field.value !== "") return;
    event.preventDefault();
    jumpToMessage(viewState, previous ? "previous" : "next");
  } else if (pressed("findInChat", event) && viewState.handles.findBar !== null) {
    event.preventDefault();
    openFind(viewState);
  } else if (pressed("ownPrompts", event) && viewState.handles.ownPrompts !== null) {
    event.preventDefault();
    openOwnPrompts(viewState);
  } else if (pressed("earlierPrompts", event) && capabilities.promptSearchKey === true && viewState.handles.promptSearch !== null) {
    event.preventDefault();
    openPromptSearch(viewState);
  }
}
