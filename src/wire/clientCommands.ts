// What a client may send, for every sender: the view, the browser shell and the
// terminal client. Apart from browserCommands.ts so that a view does not carry
// the server's tables.

import type { OverviewIntent } from "../agentOverview/contract.js";
import type { AgentsIntent } from "../agentsView/contract.js";
import type { BrowserCommand, BrowserCommandFields } from "./browserCommands.js";
import type { PanelIntent } from "./panelIntents.js";

/** Every command a client may send, with its fields. */
export type ClientCommand =
  | PanelIntent
  | OverviewIntent
  | AgentsIntent
  | { [C in BrowserCommand]: { command: C } & BrowserCommandFields[C] }[BrowserCommand];
export type ClientCommandName = ClientCommand["command"];

type WithoutName<T> = T extends unknown ? Omit<T, "command"> : never;
/** What one command carries besides its name. */
export type CommandFields<C extends ClientCommandName> = WithoutName<Extract<ClientCommand, { command: C }>>;

type FieldsArg<F> = Record<never, never> extends F ? [fields?: F] : [fields: F];

/** Send one command: a name that does not exist, a missing field or a field of another command fails to compile. */
export type EmitCommand<Result = void> = <C extends ClientCommandName>(command: C, ...fields: FieldsArg<CommandFields<C>>) => Result;

/** The commands that name a chat. */
export type ChatCommandName = Extract<ClientCommand, { chatId: string }>["command"];
type WithoutChat<T> = T extends unknown ? Omit<T, "chatId"> : never;
/** The same for the chat on screen: whoever sends the command adds its id. */
export type EmitChatCommand<Result = void> = <C extends ChatCommandName>(
  command: C, ...fields: FieldsArg<WithoutChat<CommandFields<C>>>
) => Result;

/** The message of one command. The name and the fields were checked together where they were given. */
export function commandOf(command: ClientCommandName, fields: object | undefined): ClientCommand {
  return { command, ...fields } as ClientCommand;
}
