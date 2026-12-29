import type { V2ScenarioHandler } from "./context.ts";

export const usageScenarioHandlers: Record<string, V2ScenarioHandler> = {
  "error-after": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "working then failing");
    await ctx.stateUpdate(client, sessionId, "idle", "error", { code: -32000, message: "the work failed" });
    ctx.endWork(sessionId, entry);
  },
  "error-generic": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.stateUpdate(client, sessionId, "idle", "error", { code: -32603, message: "rate limit exceeded, retry in 20s" });
    ctx.endWork(sessionId, entry);
  },
  "usage-limit": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "half of the work");
    const data = { data: { poolId: "plan", meterId: "five_hour", resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() } };
    await ctx.stateUpdate(client, sessionId, "idle", "error", { code: -32003, message: "5-hour limit reached", ...data });
    ctx.endWork(sessionId, entry);
  },
  "usage-limit-unknown": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "half of the work");
    await ctx.stateUpdate(client, sessionId, "idle", "error", { code: -32003, message: "5-hour limit reached" });
    ctx.endWork(sessionId, entry);
  },
  "notice-update": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.send(client, sessionId, {
      sessionUpdate: "notice",
      severity: "warning",
      title: "MCP server unavailable",
      description: "Continuing without it.",
    });
    await ctx.send(client, sessionId, { sessionUpdate: "notice", severity: "mystery", title: "Heads up" });
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "Noticed.");
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
  slow: async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "working on the first turn");
    await ctx.waitSlow();
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, " first turn done");
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
};
