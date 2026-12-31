// N-2: the per-chat view state `mountChatView` and its two shells share.
//
// The facts the host pushed are the shared `ChatModel` (`src/client/chatModel.ts`);
// this module adds what only a DOM mount has: mounted components, view
// preferences and one-shot focus flags. `mountChatView` creates one
// `ChatViewState` and hands the same object to the chat shell and the child
// shell, and the model's `apply*`/`present*` functions take it as it is.

import type { PromptSearchPanel } from "./promptSearchPanel.js";
import type { ContextNoticeBar } from "./contextNoticeBar.js";
import type { QuoteButton } from "./quoteButton.js";
import type { FindBar } from "./findBar.js";
import type { OwnPromptsPanel } from "./ownPromptsPanel.js";
import type { SavedPromptsPanel } from "./savedPromptsPanel.js";
import type { ReviewPanel } from "./reviewPanel.js";
import type { ContinueWithPanel } from "./continueWithPanel.js";
import type { WorktreesPanel } from "./worktreesPanel.js";
import type { AuthAccountView } from "../wire/protocol.js";
import {
  createChatModel,
  presentChat,
  presentChild,
  type ChatModel,
  type ChatSeed,
  type ChatSessionFacts,
  type ComposeFacts,
  type InteractionFacts,
  type RecoveryFacts,
} from "../client/chatModel.js";
import type { SessionOptionsView } from "../domain/acpProjection.js";
import { COMPOSER_DEFAULT_PX, type Composer } from "./composer.js";
import type { InteractionForms } from "./interactionForms.js";
import type { createQuestionTimeline } from "./questionTimeline.js";
import type { OptionsView } from "./optionsView.js";
import type { TimelineView } from "./timelineTypes.js";
import type { TranscriptControls } from "./jumpToLatest.js";
import type { AnchorReporter, AnchorValue } from "./anchorReporter.js";

type SessionState = ChatSessionFacts & {
  /** Panel open is renderer view state. */
  optionsPanelOpen: boolean;
  /** The mounted options-view component owns the panel's native
   * selects; intents are chat-scoped and die with the view. */
  optionsView: OptionsView | null;
};

type InteractionState = InteractionFacts & {
  questionTimeline: ReturnType<typeof createQuestionTimeline> | undefined;
  /** The mounted interaction-forms component owns the keyed card
   * lifecycle in #interaction-slot; intents are chat-scoped. */
  forms: InteractionForms | null;
};

/** The composer and everything displayed around it. */
type ComposeState = ComposeFacts & {
  /** The mounted composer component (null outside the chat view). */
  handle: Composer | null;
  /** Preferred height in px — host-mirrored, applied to every mount. */
  height: number;
  /** True once the height is the user's own preference (a
   * persisted state, an explicit resize, or a host-mirrored non-default). The
   * composer auto-grows until this flips. */
  heightSaved: boolean;
};

/** Mounted view handles: each dies with the view that created it. */
export type ViewHandles = {
  /** The mounted timeline view — null outside the chat view. */
  timelineView: TimelineView | null;
  /** The browser-only debounced viewport reporter and the timeline listener it
   * owns — both die with the timeline view. */
  anchorReporter: AnchorReporter | null;
  anchorScroll: { element: HTMLElement; listener: () => void } | null;
  /** The return-to-latest controls, with the back-to-last-seen link — die with their timeline view. */
  transcriptControls: TranscriptControls | null;
  /** "Review changes" over the timeline; dies with its timeline view. */
  reviewPanel: ReviewPanel | null;
  /** "Uncommitted changes" of the project, in a root chat; dies the same way. */
  uncommitted: ReviewPanel | null;
  /** "Worktrees" of the project, in a root chat; dies the same way. */
  worktrees: WorktreesPanel | null;
  /** "Search earlier messages" of a root chat; dies the same way. */
  promptSearch: PromptSearchPanel | null;
  /** "Saved prompts" of a root chat; dies the same way. */
  savedPrompts: SavedPromptsPanel | null;
  /** "Continue with another agent" of a root chat; dies the same way. */
  continueWith: ContinueWithPanel | null;
  /** "Your messages in this chat"; dies the same way. */
  ownPrompts: OwnPromptsPanel | null;
  /** "Find in this chat", of a root chat or a subagent; dies the same way. */
  findBar: FindBar | null;
  quoteButton: QuoteButton | null;
  contextNotice: ContextNoticeBar | null;
  /** The child shell's middle region; the child recovery banner installs before it. */
  childRecoveryAnchor: HTMLElement | null;
  /** The banner's visibility-menu subscription; dies with the view. */
  visibilityControls: { setForkOffered(offered: boolean): void; setAccount(account: AuthAccountView | null): void; dispose(): void } | null;
};

/** The recovery facts plus their one-shot focus flags. */
export type RecoveryState = RecoveryFacts & {
  /** One focus move per recovery transition — never per re-render. */
  restartFocusPending: boolean;
  restartFallbackFocus: boolean;
  recoveryFocusPending: "confirm" | "dismiss" | undefined;
};

export type ChatViewState = ChatModel & {
  session: SessionState;
  interactions: InteractionState;
  compose: ComposeState;
  handles: ViewHandles;
  recovery: RecoveryState;
};

/** The reading position of the displayed timeline, for an anchor reporter's `read`.
 * Both shells (root and child) report the same viewport fact. */
export function timelineAnchorRead(viewState: ChatViewState): AnchorValue | undefined {
  const timelineView = viewState.handles.timelineView;
  if (timelineView === null) return undefined;
  // A hidden surface has no layout — its geometry is not a fact.
  if (timelineView.el.clientHeight === 0) return undefined;
  const anchorItemId = timelineView.anchorFromViewport();
  return { ...(anchorItemId !== undefined ? { anchorItemId } : {}), pinned: timelineView.nearBottom() };
}

/** The state of a mount that has presented nothing yet. */
export function createChatViewState(): ChatViewState {
  const model = createChatModel();
  return {
    session: { ...model.session, optionsPanelOpen: false, optionsView: null },
    interactions: { ...model.interactions, questionTimeline: undefined, forms: null },
    compose: { ...model.compose, handle: null, height: COMPOSER_DEFAULT_PX, heightSaved: false },
    handles: {
      timelineView: null,
      anchorReporter: null,
      anchorScroll: null,
      transcriptControls: null,
      reviewPanel: null,
      uncommitted: null,
      worktrees: null,
      promptSearch: null,
      savedPrompts: null,
      continueWith: null,
      ownPrompts: null,
      findBar: null,
      quoteButton: null,
      contextNotice: null,
      childRecoveryAnchor: null,
      visibilityControls: null,
    },
    recovery: { ...model.recovery, restartFocusPending: false, restartFallbackFocus: false, recoveryFocusPending: undefined },
  };
}

/** A conversation transcript was (re)presented: the shared reset and the
 * one-shot recovery/restart focus flags. `session.optionsView`
 * and the mounted handles are left to the shell. */
export function resetForChatShell(
  state: ChatViewState,
  chatId: string,
  seed: ChatSeed & { sessionOptions: SessionOptionsView | null },
): void {
  presentChat(state, chatId, seed);
  state.session.optionsPanelOpen = false;
  state.recovery.restartFocusPending = false;
  state.recovery.restartFallbackFocus = false;
  state.recovery.recoveryFocusPending = undefined;
}

/** A restricted child transcript was presented: the shared reset, and the
 * options view is dropped. The recovery focus flags are left alone. */
export function resetForChildShell(state: ChatViewState, chatId: string, childId: string): void {
  presentChild(state, chatId, childId);
  state.session.optionsPanelOpen = false;
  state.session.optionsView = null;
}
