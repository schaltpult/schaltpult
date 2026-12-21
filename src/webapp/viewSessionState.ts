// The per-tab view session: the five values the view pipeline, the tab
// lifecycle and the project/stop/attention features share. `createApp` owns the one record;
// features read and write its fields directly instead of getter/setter pairs.

export type ProjectSelection =
  | { kind: "absent" }
  | { kind: "present"; projectId: string; canonicalDir: string };

export type ViewSessionState = {
  /** The selected project the view context binds to — never a browser-supplied global focus. */
  selection: ProjectSelection;
  /** The chat this tab currently presents (never a server claim). */
  currentChatId: string | undefined;
  /** The child this tab displays, if any. The owning root stays in currentChatId. */
  currentChildId: string | undefined;
  /** A refresh restore is in flight; the chat shell stays unmounted until the
   * host confirms the live chat, so a refused restore leaves the launcher usable. */
  restoring: boolean;
  /** The next view frame answers an attention click. */
  awaitingNextInput: boolean;
};
