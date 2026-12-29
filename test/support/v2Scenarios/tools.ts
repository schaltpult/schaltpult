import type { V2ScenarioHandler } from "./context.ts";

export const toolScenarioHandlers: Record<string, V2ScenarioHandler> = {
  tools: async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "Checking the file. ");
    await ctx.send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-1", title: "Read file", kind: "read", status: "pending" });
    await ctx.send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-1", status: "in_progress", rawInput: { path: "/tmp/a.txt" } });
    await ctx.send(client, sessionId, { sessionUpdate: "tool_call_content_chunk", toolCallId: "tool-1", content: { type: "content", content: { type: "text", text: "Checked syntax..." } } });
    await ctx.send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-1", status: "completed", content: [{ type: "content", content: { type: "text", text: "File looks good" } }] });
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "All done.");
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
  toolchunks: async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-chunks",
      title: "Stream tool",
      kind: "execute",
      status: "pending",
    });
    await ctx.toolContentChunk(client, sessionId, "tool-chunks", "chunk one ");
    await ctx.toolContentChunk(client, sessionId, "tool-chunks", "chunk two");
    await ctx.send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-chunks", status: "completed" });
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
};
