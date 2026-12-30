// The one notice that a chat's context window is filling up, for every client.

import type { UsageView } from "../wire/protocol.js";
import { COMMAND_COPY } from "./commandCopy.js";
import type { SlashCommandLite } from "./slashCommands.js";
import { windowOf } from "./usageText.js";

const NOTICE_AT = 0.8;
/** Below this the agent has made room, and a later rise is news again. */
const ROOM_AGAIN = 0.6;

export type ContextNotice = {
  readonly text: string;
  /** The agent's own command that shortens the conversation, when it has one. */
  readonly compact?: string;
};

const share = (usage: UsageView | null): number | undefined => {
  const window = usage === null ? null : windowOf(usage);
  return window === null || window.size <= 0 ? undefined : window.used / window.size;
};

export function contextIsFull(usage: UsageView | null): boolean {
  return (share(usage) ?? 0) >= NOTICE_AT;
}

function compactCommand(commands: readonly SlashCommandLite[] | null): string | undefined {
  return ["compact", "compress"].find(name => commands?.some(command => command.name === name));
}

export const CONTEXT_NOTICE_COPY = {
  newChat: COMMAND_COPY["chat.new"].label,
  dismiss: COMMAND_COPY["turn.dismiss"].label,
  boxInUse: "Send or clear your message first, then run the command.",
} as const;

/** Dismissals of one client, by chat. */
export type ContextNotices = {
  of(chatId: string, usage: UsageView | null, commands: readonly SlashCommandLite[] | null): ContextNotice | undefined;
  dismiss(chatId: string): void;
};

export function createContextNotices(): ContextNotices {
  const dismissed = new Set<string>();
  return {
    of(chatId, usage, commands) {
      const used = share(usage);
      if (used !== undefined && used < ROOM_AGAIN) dismissed.delete(chatId);
      if (used === undefined || used < NOTICE_AT || dismissed.has(chatId)) return undefined;
      const compact = compactCommand(commands);
      return {
        text: `The context window is ${Math.min(100, Math.round(used * 100))}% full. The agent may soon lose track of the start of this chat.`,
        ...(compact === undefined ? {} : { compact }),
      };
    },
    dismiss: chatId => { dismissed.add(chatId); },
  };
}
