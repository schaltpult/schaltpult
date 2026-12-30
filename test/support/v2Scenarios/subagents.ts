import type { V2ScenarioContext, V2ScenarioHandler, V2WorkRequest } from "./context.ts";

async function runSubagents(ctx: V2ScenarioContext, { client, sessionId, scenario, entry }: V2WorkRequest): Promise<void> {
  const child = ctx.childFor(sessionId);
  await ctx.stateUpdate(client, sessionId, "running");
  // Replayable association + a current snapshot, exactly like a live agent.
  await ctx.announceChild(client, sessionId, child, {
    capabilities: { cancel: {} },
    state: { state: "running" },
  });
  await ctx.childState(client, child.childSessionId, "running");
  await ctx.childChunk(client, child.childSessionId, `child-${ctx.currentMessageSeq()}`, "child research");
  // A directed message in both transcripts (the enclosing session is the
  // view; participants are root → child).
  await ctx.send(client, sessionId, {
    sessionUpdate: "session_message",
    messageId: `dm-root-${ctx.currentMessageSeq()}`,
    senderSessionId: sessionId,
    recipientSessionId: child.childSessionId,
    content: [{ type: "text", text: "Please investigate" }],
  });
  await ctx.send(client, child.childSessionId, {
    sessionUpdate: "session_message",
    messageId: `dm-child-${ctx.currentMessageSeq()}`,
    senderSessionId: sessionId,
    recipientSessionId: child.childSessionId,
    senderMessageId: `dm-root-${ctx.currentMessageSeq()}`,
    content: [{ type: "text", text: "Please investigate" }],
  });

  if (scenario === "subagents-hold") {
    const childWork = ctx.beginWork(child.childSessionId);
    await ctx.childChunk(client, child.childSessionId, `child-${ctx.currentMessageSeq()}-working`, "child working");
    await childWork.waitCancel;
    await ctx.childChunk(client, child.childSessionId, `child-${ctx.currentMessageSeq()}-stop`, " child stopped.");
    await ctx.childState(client, child.childSessionId, "idle", "cancelled");
    ctx.endWork(child.childSessionId, childWork);
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
    return;
  }

  if (scenario === "subagents-parent-cancel") {
    await ctx.send(client, child.childSessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "child-tool",
      title: "Child tool",
      kind: "read",
      status: "pending",
    });
    // The client settles this card when the child reports idle(cancelled).
    const pending = ctx.requestPermission(client, child.childSessionId, {
      sessionId: child.childSessionId,
      title: "Child permission",
      description: "The child wants to read a file.",
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Deny", kind: "reject_once" },
      ],
    });
    void pending.catch(() => {});
    const rootWork = ctx.beginWork(sessionId);
    await rootWork.waitCancel;
    // The agent decides the child's dependent work stops; the client
    // learns it only from this report.
    await ctx.childChunk(client, child.childSessionId, `child-${ctx.currentMessageSeq()}-stop`, " child stopped.");
    await ctx.childState(client, child.childSessionId, "idle", "cancelled");
    await ctx.stateUpdate(client, sessionId, "idle", "cancelled");
    ctx.endWork(sessionId, rootWork);
    return;
  }

  // subagents: a child permission the test answers, then both sides idle.
  await ctx.send(client, child.childSessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: "child-tool",
    title: "Child tool",
    kind: "read",
    status: "pending",
  });
  await ctx.childState(client, child.childSessionId, "requires_action");
  const answer = await ctx.requestPermission(client, child.childSessionId, {
    sessionId: child.childSessionId,
    title: "Child permission",
    description: "The child wants to read a file.",
    subject: {
      type: "tool_call",
      toolCall: { toolCallId: "child-tool", title: "Child tool", kind: "read", status: "pending" },
    },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "reject", name: "Deny", kind: "reject_once" },
    ],
  });
  await ctx.childState(client, child.childSessionId, "running");
  const outcome = (answer as { outcome?: { outcome?: string; optionId?: string } }).outcome;
  const allowed = outcome?.outcome === "selected" && outcome.optionId === "allow";
  await ctx.send(client, child.childSessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: "child-tool",
    status: allowed ? "completed" : "cancelled",
    content: [{ type: "content", content: { type: "text", text: allowed ? "child tool done" : "child tool denied" } }],
  });
  await ctx.childChunk(client, child.childSessionId, `child-${ctx.currentMessageSeq()}-answer`, "child permission answered");
  await ctx.childState(client, child.childSessionId, "idle", "end_turn");
  await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
  ctx.endWork(sessionId, entry);
}

const runSubagentsHandler: V2ScenarioHandler = async (ctx, request) => {
  await runSubagents(ctx, request);
};

export const subagentScenarioHandlers: Record<string, V2ScenarioHandler> = {
  "subagents": runSubagentsHandler,
  "subagents-hold": runSubagentsHandler,
  "subagents-parent-cancel": runSubagentsHandler,
  "subagents-left": async (ctx, { client, sessionId, entry }) => {
    const child = ctx.childFor(sessionId);
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.announceChild(client, sessionId, child, { capabilities: { cancel: {} }, state: { state: "running" } });
    void ctx.requestPermission(client, child.childSessionId, {
      sessionId: child.childSessionId, title: "Forgotten permission", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    }).catch(() => {});
    await ctx.childState(client, child.childSessionId, "requires_action");
    await new Promise(resolve => setTimeout(resolve, 400));
    await ctx.childState(client, child.childSessionId, "idle", "end_turn");
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
  "subagents-error": async (ctx, { client, sessionId, entry }) => {
    const child = ctx.childFor(sessionId);
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.announceChild(client, sessionId, child, { capabilities: { cancel: {} }, state: { state: "running" } });
    await ctx.childState(client, child.childSessionId, "running");
    await ctx.childState(client, child.childSessionId, "idle", "error", { code: -32603, message: "child exploded" });
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
};
