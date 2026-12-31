// Browser-safe wire contract: "Continue with another agent" answers.
// Type-only — no runtime imports.

export type ContinueAgentView = { readonly name: string; readonly displayName: string };

/** Connection-scoped answer to `chat/continue-options`. */
export type ContinueOptionsAnswer = {
  readonly chatId: string;
  readonly agents: readonly ContinueAgentView[];
};

export type ContinueFrames =
  | ({ t: "continue-options" } & ContinueOptionsAnswer);
