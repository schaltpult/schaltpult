import type { V2ScenarioHandler } from "./context.ts";

export const diffScenarioHandlers: Record<string, V2ScenarioHandler> = {
  diffs: async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    const patchText = [
      "diff --git /w/a.txt /w/a.txt",
      "--- /w/a.txt",
      "+++ /w/a.txt",
      "@@ -1,3 +1,3 @@",
      " {",
      '-  "debug": false',
      '+  "debug": true',
      " }",
      "",
    ].join("\n");
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-diffs",
      title: "Apply diff",
      kind: "edit",
      status: "completed",
      content: [
        {
          type: "diff",
          changes: [{ operation: "modify", path: "/w/a.txt", fileType: "text" }],
          patch: { format: "git_patch", text: patchText },
        },
        {
          type: "diff",
          changes: [{ operation: "delete", path: "/w/old.txt", fileType: "text" }],
        },
        {
          type: "diff",
          changes: [{ operation: "modify", path: "/w/logo.png", fileType: "binary", mimeType: "image/png" }],
        },
      ],
    });
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
  "diffs-two-files": async (ctx, { client, sessionId, entry }) => {
    await ctx.stateUpdate(client, sessionId, "running");
    const patch = (name: string): string => [
      `diff --git /w/${name} /w/${name}`,
      `--- /w/${name}`,
      `+++ /w/${name}`,
      "@@ -1 +1 @@",
      "-old line",
      "+new line",
      "",
    ].join("\n");
    await ctx.send(client, sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-diffs",
      title: "Apply diff",
      kind: "edit",
      status: "completed",
      content: [
        {
          type: "diff",
          changes: [{ operation: "modify", path: "/w/a.txt", fileType: "text" }],
          patch: { format: "git_patch", text: patch("a.txt") },
        },
        {
          type: "diff",
          changes: [{ operation: "modify", path: "/w/b.txt", fileType: "text" }],
          patch: { format: "git_patch", text: patch("b.txt") },
        },
      ],
    });
    await ctx.stateUpdate(client, sessionId, "idle", "end_turn");
    ctx.endWork(sessionId, entry);
  },
};
