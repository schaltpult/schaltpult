// Shared recovery wire frames for the renderer specs: one object shape, one
// place to add a host fact.
export function recoveryFrame(kind: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    t: "recovery",
    chatId: "c1",
    kind,
    agentName: "demo-agent",
    agentDisplayName: "Demo Agent",
    cwd: "/workspace/repo",
    ...extra,
  };
}
