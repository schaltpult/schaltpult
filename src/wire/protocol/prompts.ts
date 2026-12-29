// Browser-safe wire contract: prompt history, saved prompts and rules.
// Type-only — no runtime imports.

/** One message the user sent before; `saving` off means there are none. */
export type EarlierPrompt = { text: string; at: number; title?: string };

/** A prompt the user keeps under a name. */
export type NamedPrompt = { name: string; text: string };
/** The whole list, and why the last request did not work. */
export type SavedPromptsAnswer = { prompts: readonly NamedPrompt[]; problem?: string };

/** An "always allow" rule in words: every part it compares, one per line. */
export type PermissionRuleText = { title: string; lines: string[] };
/** A rule a card can offer; `optionId` is the "allow once" answer it goes with. */
export type PermissionRuleOffer = PermissionRuleText & { optionId: string };
export type PermissionRuleView = PermissionRuleText & { id: string };
/** The rules of one project, and why the last request did not work. */
export type PermissionRulesAnswer = { rules: readonly PermissionRuleView[]; problem?: string };

export type PromptFrames =
  /** Prompt rejection feedback: reason to display + the dropped draft to restore. */
  | { t: "prompt-error"; chatId: string; reason: string; draft: string }
  /** Connection-scoped answer to `chat/prompts`, newest first. */
  | { t: "chat-prompts"; chatId: string; prompts: readonly EarlierPrompt[]; saving: boolean }
  /** Connection-scoped answer to the `chat/saved-prompt*` commands. */
  | ({ t: "saved-prompts"; chatId: string } & SavedPromptsAnswer)
  /** Connection-scoped answer to the `settings/permission-rule*` commands, and
   * sent after a rule was saved on a card. */
  | ({ t: "permission-rules"; projectId: string } & PermissionRulesAnswer);
