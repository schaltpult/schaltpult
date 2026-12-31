// What the host of a chat mount offers. Shared by every webview component.

import type { ProjectGit } from "../client/projectGit.js";
import type { ProjectWorktrees } from "../client/projectWorktrees.js";

/** The uncommitted changes of the project, where the host can read them. */
export type UncommittedChanges = Pick<ProjectGit, "offered" | "changes" | "loading" | "load"> & {
  /** Runs after each change of any of these; returns how to end that. */
  subscribe(run: () => void): () => void;
};

/** The worktrees of the project, where the host can make them. */
export type WorktreesAccess = ProjectWorktrees & {
  offered(): boolean;
  subscribe(run: () => void): () => void;
  rename(chatId: string, title: string): void;
};

/** Host-advertised interaction affordances. Omitted = supported (native). */
export interface InteractionCapabilities {
  autoApprove?: boolean;
  openLocation?: boolean;
  /** Session options (option pickers, favorites, the options panel). */
  sessionOptions?: boolean;
  /** The browser shell reports its per-tab viewport on a
   * trailing scroll idle. Omitted for the native VSIX mount — the native
   * panel keeps reporting only on switch-away. */
  viewportReports?: boolean;
  /** The composer keeps a sent text until the host accepts it. Omitted for the
   * native VSIX mount, whose send boundary answers at once. */
  sharedQueue?: boolean;
  /** Clipboard bridge for host-composed text. Unlike the flags above, an
   * omitted bridge means this shell cannot copy at all — it is never a
   * native default, and the renderer has no fallback clipboard access. */
  copyText?: (text: string) => Promise<"copied" | "copy-failed">;
  /** Browser rows wait for host copy outcomes; the
   * native VSIX mount omits it and keeps immediate feedback. */
  hostConfirmedCopy?: boolean;
  /** The browser shell names the child card's host-supplied
   * owner designation. Omitted for the native VSIX mount, which keeps its
   * shipped owner literal. */
  childOwnerDesignation?: boolean;
  /** The host opens a native diff editor for `tool/review-diff`, so the
   * tool row offers a Review diff button. VS Code sets it; the
   * browser (whose inline viewer is the review surface) omits it. */
  hostDiffReview?: boolean;
  /** The browser shell owns the sliders View menu toggle and re-parents the
   * shared visibility groups into it; the native mount renders the menu
   * button in the banner. */
  externalViewMenu?: boolean;
  /** Offer a text as a file to save. Omitted in VS Code, where the host writes
   * the file (`chat/save-markdown`). */
  saveText?: (name: string, text: string) => void;
  /** Alt+R searches the earlier messages. VS Code omits it: there Alt with a
   * letter opens a menu of the window. */
  promptSearchKey?: boolean;
  /** Start a new chat, beside `chatId`. VS Code omits it: its host does (`chat/new-chat`). */
  newChat?: (chatId: string) => void;
  /** VS Code omits it: it has a Source Control view of its own. */
  uncommitted?: UncommittedChanges;
  /** VS Code omits it. */
  worktrees?: WorktreesAccess;
  /** The host can open the message in an editor tab (VS Code). */
  messageEditor?: boolean;
}
