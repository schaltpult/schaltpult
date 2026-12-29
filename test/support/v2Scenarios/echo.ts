import type { V2ScenarioContext, V2WorkRequest } from "./context.ts";

/** The agent owns the message content; renamed scenarios reconcile by
 * messageId, never by the submitted text. */
export function canonicalPromptText(scenario: string, text: string): string {
  return scenario === "echo-rename-before" || scenario === "echo-rename-after"
    ? `renamed: ${text}`
    : text;
}

/** echo-before/echo-rename-before insert the user message before the response. */
export async function emitBeforeResponse(
  ctx: V2ScenarioContext,
  { client, sessionId, scenario, messageId, canonicalText }: V2WorkRequest & { messageId: string; canonicalText: string },
): Promise<void> {
  if (scenario === "echo-before" || scenario === "echo-rename-before") {
    await ctx.userMessage(client, sessionId, messageId, canonicalText);
  }
}

/** Every inserted prompt is reported live; echo-before already did it and
 * echo-chunks uses streamed chunks instead. */
export function emitAfterResponse(
  ctx: V2ScenarioContext,
  { client, sessionId, scenario, messageId, canonicalText }: V2WorkRequest & { messageId: string; canonicalText: string },
): void {
  if (scenario === "echo-chunks") {
    void (async () => {
      await ctx.send(client, sessionId, {
        sessionUpdate: "user_message",
        messageId,
        content: [],
      });
      await ctx.send(client, sessionId, {
        sessionUpdate: "user_message_chunk",
        messageId,
        content: { type: "text", text: "hello " },
      });
      await ctx.send(client, sessionId, {
        sessionUpdate: "user_message_chunk",
        messageId,
        content: { type: "text", text: "echo" },
      });
    })().catch(() => {});
  }
  if (scenario !== "echo-before" && scenario !== "echo-rename-before" && scenario !== "echo-chunks") {
    void ctx.userMessage(client, sessionId, messageId, canonicalText).catch(() => {});
  }
}
