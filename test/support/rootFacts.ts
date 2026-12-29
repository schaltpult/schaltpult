// A ready, idle root as the roots projection reads it; tests override the
// facts they care about.
import type { RootFacts } from "../../src/agentOverview/rootsProjection.js";
import { provisionalBinding } from "../../src/connection/sessionBinding.js";

export function root(chatId: string, overrides?: Partial<RootFacts>): RootFacts;
export function root(overrides?: Partial<RootFacts>): RootFacts;
export function root(arg: string | Partial<RootFacts> = {}, overrides: Partial<RootFacts> = {}): RootFacts {
  const chatId = typeof arg === "string" ? arg : arg.chatId ?? "chat-1";
  const fields = typeof arg === "string" ? overrides : arg;
  return {
    chatId,
    agentName: "demo-agent",
    agentDisplayName: "Demo Agent",
    cwd: `/work/${chatId}`,
    lifecycle: { phase: "ready" } as RootFacts["lifecycle"],
    turn: { phase: "idle" } as RootFacts["turn"],
    binding: provisionalBinding(),
    creatingSession: false,
    stopping: false,
    pendingRequests: [],
    ordinal: 1,
    unread: false,
    hasDraft: false,
    queued: 0,
    scheduled: 0,
    background: 0,
    ...fields,
  };
}
