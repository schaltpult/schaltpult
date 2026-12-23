/** One answer of a prompt: its wording and the chat command it sends. */
export type PromptChoice = {
  readonly label: string;
  readonly command: string;
  /** Fields of the command besides the chat id. */
  readonly extra?: Readonly<Record<string, unknown>>;
  /** The answer a client may emphasise. */
  readonly primary?: boolean;
};
