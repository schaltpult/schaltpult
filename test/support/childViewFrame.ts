// A `show-child` view frame for the child renderer suites; tests override the
// fields they exercise.

export function showChildFrame(chatId: string, childId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    t: "view",
    view: "show-child",
    chatId,
    childId,
    cwd: "/ws",
    designation: "Subagent · Researcher",
    breadcrumb: [{ label: "Root talk", chatId }],
    pinnedNotice: "This subagent's work is assigned by Root talk.",
    cancelPermitted: false,
    cancelPending: false,
    historical: false,
    usage: null,
    usageHistorical: false,
    dirs: {},
    draft: null,
    ...over,
  };
}
