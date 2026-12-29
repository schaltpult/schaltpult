import type { V2ScenarioHandler } from "./context.ts";

export const planScenarioHandlers: Record<string, V2ScenarioHandler> = {
  plans: async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.planUpdate(client, sessionId, {
      type: "items",
      planId: "plan-a",
      entries: [{ content: "First step", priority: "high", status: "pending" }],
    });
    await ctx.planUpdate(client, sessionId, {
      type: "items",
      planId: "plan-b",
      entries: [
        { content: "Second plan one", priority: "medium", status: "pending" },
        { content: "Second plan two", priority: "low", status: "pending" },
      ],
    });
    await ctx.planUpdate(client, sessionId, {
      type: "items",
      planId: "plan-a",
      entries: [{ content: "First step", priority: "high", status: "completed" }],
    });
    await ctx.send(client, sessionId, { sessionUpdate: "plan_removed", planId: "plan-b" });
    await ctx.planUpdate(client, sessionId, {
      type: "markdown",
      planId: "plan-md",
      content: "# Notes\n\n- markdown plan",
    });
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
};
