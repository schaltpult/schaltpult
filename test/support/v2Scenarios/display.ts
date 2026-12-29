import type { V2ScenarioHandler } from "./context.ts";

export const displayScenarioHandlers: Record<string, V2ScenarioHandler> = {
  replace: async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.agentMessage(client, sessionId, "agent-msg-1", "First version.");
    await ctx.agentChunk(client, sessionId, "agent-msg-1", " Appended.");
    await ctx.agentMessage(client, sessionId, "agent-msg-2", "Second message.");
    await ctx.agentMessage(client, sessionId, "agent-msg-1", "Replaced version.");
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
  background: async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "Background work running.");
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn", undefined, [
      { type: "terminal", terminalId: "term-1" },
      { type: "tool_call", toolCallId: "bg-1" },
    ]);
    ctx.endWork(sessionId, entry);
    // A repeated idle snapshot is idempotent for the turn but still carries
    // the current background list; the host must publish the empty one.
    setTimeout(() => {
      void ctx.stateUpdate(client, sessionId, "idle", "end_turn", undefined, []).catch(() => {});
    }, 2000);
  },
  "background-list": async (ctx, { client, sessionId, entry }) => {
    const watch = { type: "tool_call", toolCallId: "bg-watch" };
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update", toolCallId: "bg-server", title: "Start the dev server", kind: "execute",
      status: "completed", content: [{ type: "terminal", terminalId: "bg-term" }],
    });
    await ctx.send(client, sessionId, {
      sessionUpdate: "terminal_update", terminalId: "bg-term", command: "npm run dev", cwd: "/workspace/project",
      capabilities: { cancel: {} },
    });
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update", toolCallId: "bg-watch", title: "Watch deploy logs", kind: "other",
      status: "pending", capabilities: { cancel: {} },
    });
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "The dev server is up.");
    const terminalStopped = ctx.waitForTerminalCancel("bg-term");
    const toolStopped = ctx.waitForToolCancel("bg-watch");
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn", undefined, [{ type: "terminal", terminalId: "bg-term" }, watch]);
    ctx.endWork(sessionId, entry);
    void (async () => {
      const signal = await terminalStopped;
      await ctx.send(client, sessionId, {
        sessionUpdate: "terminal_update", terminalId: "bg-term", capabilities: null, exitStatus: { signal },
      });
      await ctx.stateUpdate(client, sessionId, "idle", "end_turn", undefined, [watch]);
      await toolStopped;
      await ctx.send(client, sessionId, {
        sessionUpdate: "tool_call_update", toolCallId: "bg-watch", capabilities: null, status: "cancelled",
      });
      await ctx.stateUpdate(client, sessionId, "idle", "end_turn", undefined, []);
    })().catch(() => {});
  },
  terminal: async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-terminal",
      title: "Run tests",
      kind: "execute",
      status: "in_progress",
    });
    await ctx.send(client, sessionId, {
      sessionUpdate: "terminal_update",
      terminalId: "term-1",
      command: "cargo test",
      cwd: "/workspace/project",
      capabilities: { cancel: {} },
    });
    await ctx.send(client, sessionId, {
      sessionUpdate: "terminal_output_chunk",
      terminalId: "term-1",
      data: Buffer.from("running 2 tests\r\n").toString("base64"),
    });
    await ctx.send(client, sessionId, {
      sessionUpdate: "terminal_output_chunk",
      terminalId: "term-1",
      // ANSI colour + an OSC title, both stripped by the transcript.
      data: Buffer.from("\u001b]0;cargo test\u0007\u001b[32mtest one ok\u001b[0m\r\n").toString("base64"),
    });
    await ctx.send(client, sessionId, {
      sessionUpdate: "terminal_output_chunk",
      terminalId: "term-1",
      // A lone CR: the partial progress line is replaced, not piled up.
      data: Buffer.from("progress 10%\rprogress 100%\r\n").toString("base64"),
    });
    await ctx.send(client, sessionId, {
      sessionUpdate: "terminal_update",
      terminalId: "term-1",
      capabilities: null,
      exitStatus: { exitCode: 0, signal: null },
    });
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-terminal",
      status: "completed",
      content: [{ type: "terminal", terminalId: "term-1" }],
    });
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
  "terminal-cancel": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-terminal-cancel",
      title: "Run a long command",
      kind: "execute",
      status: "in_progress",
      content: [{ type: "terminal", terminalId: "term-cancel" }],
    });
    await ctx.send(client, sessionId, {
      sessionUpdate: "terminal_update",
      terminalId: "term-cancel",
      command: "sleep 10",
      cwd: "/workspace/project",
      capabilities: { cancel: {} },
      output: { data: Buffer.from("working...\n").toString("base64") },
    });
    const signal = await ctx.waitForTerminalCancel("term-cancel");
    // Confirmation is the concrete exit status, not the cancel response.
    await ctx.send(client, sessionId, {
      sessionUpdate: "terminal_update",
      terminalId: "term-cancel",
      capabilities: null,
      exitStatus: { signal },
    });
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-terminal-cancel",
      status: "cancelled",
    });
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
  "tool-cancel": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-held",
      title: "Hold a tool call",
      kind: "execute",
      status: "in_progress",
      capabilities: { cancel: {} },
    });
    await ctx.waitForToolCancel("tool-held");
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-held",
      capabilities: null,
      status: "cancelled",
    });
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
};
