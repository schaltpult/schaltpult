import type { V2ScenarioContext, V2ScenarioHandler, V2ScenarioClient, V2Work } from "./context.ts";

const PERMISSION_OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

async function runPermission(
  ctx: V2ScenarioContext,
  client: V2ScenarioClient,
  sessionId: string,
  scenario: string,
  entry: V2Work,
): Promise<void> {
  const toolCall = {
    toolCallId: "tool-permission",
    title: scenario === "permission-command" ? "Run a command" : "Permission tool",
    kind: scenario === "permission-command" ? "execute" : "read",
    status: "pending",
    ...(scenario === "permission-command" ? {} : { rawInput: { query: "permission" }, locations: [{ path: "/tmp/permission.txt", line: 1 }] }),
  };
  await ctx.send(client, sessionId, { sessionUpdate: "tool_call_update", ...toolCall });
  await ctx.stateUpdate(client, sessionId, "requires_action");
  const subject = scenario === "permission-none"
    ? undefined
    : scenario === "permission-command"
      ? { type: "command", command: "echo permission", cwd: "/tmp", toolCallId: "tool-permission" }
      : { type: "tool_call", toolCall };
  const answer = await ctx.requestPermission(client, sessionId, {
    sessionId,
    title: scenario === "permission-none" ? "Generic permission" : "Smoke permission",
    description: "The agent wants to continue.",
    ...(subject !== undefined ? { subject } : {}),
    options: PERMISSION_OPTIONS,
  });
  if (entry.cancelled) return;
  await ctx.stateUpdate(client, sessionId, "running");
  const outcome = (answer as { outcome?: { outcome?: string; optionId?: string } }).outcome;
  if (outcome?.outcome === "selected" && outcome.optionId === "allow") {
    await ctx.send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-permission", status: "completed", content: [{ type: "content", content: { type: "text", text: "allowed" } }] });
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "Permission granted. Done.");
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
  } else {
    await ctx.send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-permission", status: "cancelled" });
    await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, "Permission declined. Done.");
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
  }
  ctx.endWork(sessionId, entry);
}

async function runRuleRequest(ctx: V2ScenarioContext, request: Parameters<V2ScenarioHandler>[1]): Promise<void> {
  const { client, sessionId, scenario, entry } = request;
  // The whole subject is the test's: what an "always allow" rule compares.
  await ctx.stateUpdate(client, sessionId, "requires_action");
  const answer = await ctx.requestPermission(client, sessionId, {
    sessionId, title: "Rule request", subject: JSON.parse(scenario.slice("rule-request ".length)),
    options: PERMISSION_OPTIONS,
  });
  if (entry.cancelled) return;
  await ctx.stateUpdate(client, sessionId, "running");
  const { outcome } = answer as { outcome?: { outcome?: string } };
  await ctx.agentChunk(client, sessionId, `agent-${ctx.currentMessageSeq()}`, `Rule answer: ${outcome?.outcome}`);
  await ctx.stateUpdate(client, sessionId, "idle");
  ctx.endWork(sessionId, entry);
}

export const permissionScenarioHandlers: Record<string, V2ScenarioHandler> = {
  "permission-left": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    void ctx.requestPermission(client, sessionId, { sessionId, title: "Forgotten permission", options: PERMISSION_OPTIONS }).catch(() => {});
    await ctx.stateUpdate(client, sessionId, "requires_action");
    await new Promise(resolve => setTimeout(resolve, 400));
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
  "background-question": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
    void ctx.requestPermission(client, sessionId, { sessionId, title: "Background permission", options: PERMISSION_OPTIONS }).catch(() => {});
  },
  "permission": async (ctx, request) => {
    await ctx.stateUpdate(request.client, request.sessionId, "running");
    await runPermission(ctx, request.client, request.sessionId, request.scenario, request.entry);
  },
  "permission-command": async (ctx, request) => {
    await ctx.stateUpdate(request.client, request.sessionId, "running");
    await runPermission(ctx, request.client, request.sessionId, request.scenario, request.entry);
  },
  "permission-none": async (ctx, request) => {
    await ctx.stateUpdate(request.client, request.sessionId, "running");
    await runPermission(ctx, request.client, request.sessionId, request.scenario, request.entry);
  },
};

export const ruleRequestHandler = runRuleRequest;
