// Text-chunk builders for the stream aggregation suites.

export const messageChunkVariants = {
  agent: "agent_message_chunk",
  thought: "agent_thought_chunk",
  user: "user_message_chunk",
} as const;

export type MessageChunkKind = keyof typeof messageChunkVariants;

/** A text message chunk; `messageId === undefined` omits the field, `null` sends an explicit null. */
export function chunk(kind: MessageChunkKind, text: string, messageId?: string | null) {
  return {
    sessionUpdate: messageChunkVariants[kind],
    ...(messageId === undefined ? {} : { messageId }),
    content: { type: "text" as const, text },
  };
}
