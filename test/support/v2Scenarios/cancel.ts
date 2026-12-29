import type { V2ScenarioContext, V2ScenarioHandler, V2WorkRequest } from "./context.ts";

export const cancelScenarioHandlers: Record<string, V2ScenarioHandler> = {
  "cancel-inserted": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "Working until stopped...");
    await entry.waitCancel;
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, " stopped.");
    await ctx.stateUpdate(client, sessionId, "idle", "cancelled");
    ctx.endWork(sessionId, entry);
  },
};

/** Default work plus agent-initiated foreground work (`agent-work`). */
export async function runDefaultWork(ctx: V2ScenarioContext, { client, sessionId, scenario, entry, userText }: V2WorkRequest): Promise<void> {
  await ctx.stateUpdate(client, sessionId, "running");
  await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, `Answer to: ${userText}`);
  await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
  ctx.endWork(sessionId, entry);
  if (scenario === "agent-work") {
    // Agent-initiated foreground work with no prompt (plan D7): running
    // without a submission, stoppable with session/cancel.
    setImmediate(() => {
      const followUp = ctx.beginWork(sessionId);
      void (async () => {
        await ctx.stateUpdate(client, sessionId, "running");
        await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}-goal`, "Pursuing a background goal...");
        await followUp.waitCancel;
        await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}-goal`, " goal stopped.");
        await ctx.stateUpdate(client, sessionId, "idle", "cancelled");
        ctx.endWork(sessionId, followUp);
      })().catch(() => { ctx.endWork(sessionId, followUp); });
    });
  }
}

/** Held prompt: the response stays pending until cancel, then -32800. */
export async function runCancelHeldPrompt(
  ctx: V2ScenarioContext,
  { client, sessionId, entry }: V2WorkRequest,
): Promise<never> {
  await ctx.stateUpdate(client, sessionId, "running");
  await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "Working until stopped...");
  await entry.waitCancel;
  await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, " stopped.");
  await ctx.stateUpdate(client, sessionId, "idle", "cancelled");
  ctx.endWork(sessionId, entry);
  throw ctx.requestError(-32800, "prompt cancelled before insertion");
}
