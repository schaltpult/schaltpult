import type { CapturedTurn } from "../wire/panelIntents.js";
import type { ChatCommandName, CommandFields } from "../wire/clientCommands.js";

/** The commands that say everything with the chat's id. */
type PlainChatCommand = {
  [C in ChatCommandName]: { chatId: string } extends CommandFields<C> ? C : never;
}[ChatCommandName];

/** One answer of a prompt: its wording and the chat command it sends. */
export type PromptChoice = {
  readonly label: string;
  /** The answer a client may emphasise. */
  readonly primary?: boolean;
} & (
  | { readonly command: PlainChatCommand; readonly extra?: undefined }
  | { readonly command: "chat/auth-pick"; readonly extra: { readonly methodId: string } }
  | { readonly command: "chat/cancel-turn" | "chat/dismiss-health"; readonly extra: CapturedTurn }
);
