import type { ChatRegistry, ChatRegistryEntry } from "../chat/chatRegistry.js";
import type { AggregateViewSeams, ChatService, ChatServiceEvents } from "./chatService.js";
import { createEmitter } from "../util/emitter.js";

/** Application-owned aggregate ingestion; presentation state remains with each view. */
export type ProjectFactEvent =
  | { type: "membership"; chatIds: readonly string[]; removed?: readonly string[] }
  /** Pre-retirement announcement — each view retains its own
   * draft against the shared, still-live transcript. */
  | { type: "stopping"; chatId: string; transcript: { rev: number; items: readonly import("../timeline/types.js").TimelineItem[] } }
  | { type: "registered"; chatId: string; agentName: string; cwd: string }
  | { type: "overlay"; chatId: string; up: boolean; label?: string }
  | { [K in keyof AggregateViewSeams]-?: { type: "aggregate"; chatId: string; seam: K; args: Parameters<NonNullable<AggregateViewSeams[K]>> } }[keyof AggregateViewSeams];

type ProjectChatFacts = {
  chatId: string;
  agentName: string;
  cwd: string;
  revision: number;
  timelineRevision: number;
  ordinal: number;
  sessionTitle?: string;
  pendingInteractions?: ReturnType<ChatRegistryEntry["chat"]["pendingInteractions"]>;
  children?: ReturnType<ChatRegistryEntry["chat"]["subagentTree"]>;
  childRevisions: Readonly<Record<string, number>>;
  state?: Parameters<AggregateViewSeams["onStateChange"]>[0];
  queue?: Parameters<NonNullable<AggregateViewSeams["onQueuedChange"]>>[0];
  health?: Parameters<NonNullable<AggregateViewSeams["onTurnHealth"]>>[0];
  /** The current stall dismissed by the user. */
  healthDismissed?: boolean;
};

export function createProjectFacts(service: Pick<ChatService, "attach">, registry?: Pick<ChatRegistry, "all" | "get" | "onChatsChange">) {
  const chats = new Map<string, ProjectChatFacts>();
  const subscribers = createEmitter<[ProjectFactEvent]>({ snapshot: false });
  let disposed = false;
  let ordinal = 0;
  let membership: string[] = [];
  function publish(event: ProjectFactEvent): void {
    if (disposed) return;
    subscribers.emit(event);
  }
  function ensure(chatId: string, agentName: string, cwd: string): ProjectChatFacts {
    let facts = chats.get(chatId);
    if (!facts) {
      facts = { chatId, agentName, cwd, revision: 0, timelineRevision: 0, ordinal: ++ordinal, childRevisions: {} };
      chats.set(chatId, facts);
    }
    return facts;
  }
  function refresh(chatId: string): void {
    const entry = registry?.get(chatId);
    const facts = chats.get(chatId);
    if (!entry || !facts) return;
    facts.sessionTitle = entry.chat.sessionTitle();
    facts.pendingInteractions = entry.chat.pendingInteractions();
    facts.children = entry.chat.subagentTree();
  }
  function syncMembership(entries: ChatRegistryEntry[]): void {
    const ids = entries.map((entry) => entry.chatId);
    const live = new Set(ids);
    for (const id of chats.keys()) if (!live.has(id)) chats.delete(id);
    for (const entry of entries) {
      ensure(entry.chatId, entry.agentName, entry.cwd);
      refresh(entry.chatId);
    }
    if (ids.length !== membership.length || ids.some((id, i) => id !== membership[i])) {
      const removed = membership.filter((id) => !live.has(id));
      membership = ids;
      publish({ type: "membership", chatIds: [...ids], ...(removed.length > 0 ? { removed } : {}) });
    }
  }
  const unsubscribeRegistry = registry?.onChatsChange(({ entries }) => syncMembership(entries));
  if (registry) syncMembership(registry.all());
  const events: ChatServiceEvents = {
    chatRegistered(chatId, agentName, cwd) {
      ensure(chatId, agentName, cwd);
      refresh(chatId);
      publish({ type: "registered", chatId, agentName, cwd });
    },
    loadOverlay(chatId, up, label) {
      publish({ type: "overlay", chatId, up, ...(label !== undefined ? { label } : {}) });
    },
  };
  const detach = service.attach({
    events,
    makeView(chatId, agentName, cwd): AggregateViewSeams {
      const facts = ensure(chatId, agentName, cwd);
      function emit<K extends keyof AggregateViewSeams>(seam: K, ...args: Parameters<NonNullable<AggregateViewSeams[K]>>): void {
        if (disposed) return;
        facts.revision++;
        refresh(chatId);
        publish({ type: "aggregate", chatId, seam, args } as ProjectFactEvent);
      }
      return {
        emit(env) { if (!disposed) facts.timelineRevision = env.rev; emit("emit", env); },
        onStateChange(state) { if (!disposed) facts.state = state; emit("onStateChange", state); },
        onSessionInfo(info) { emit("onSessionInfo", info); },
        onInteractionsChange() { emit("onInteractionsChange"); },
        onQueuedChange(queue) { if (!disposed) facts.queue = queue; emit("onQueuedChange", queue); },
        onQueuedDeliveryFailure(failure) { emit("onQueuedDeliveryFailure", failure); },
        onSubagentsChange(change) { emit("onSubagentsChange", change); },
        onChildOp(env) { if (!disposed) facts.childRevisions = { ...facts.childRevisions, [env.childId]: env.rev }; emit("onChildOp", env); },
        onTurnHealth(health) { if (!disposed) facts.health = health; emit("onTurnHealth", health); },
        onHealthDismissal(dismissed) { if (!disposed) facts.healthDismissed = dismissed; emit("onHealthDismissal", dismissed); },
        onOptionError(configId, reason) { emit("onOptionError", configId, reason); },
      };
    },
  });
  return {
    refresh(chatId: string): void { if (!disposed) refresh(chatId); },
    snapshot(chatId: string): ReturnType<ChatRegistryEntry["chat"]["snapshot"]> | undefined {
      if (disposed) return undefined;
      const entry = registry?.get(chatId);
      if (!entry || !chats.has(chatId)) return undefined;
      const snapshot = entry.chat.snapshot();
      refresh(chatId);
      return snapshot;
    },
    /** Called synchronously BEFORE the live registry entry is removed. */
    notifyStop(chatId: string, transcript: { rev: number; items: readonly import("../timeline/types.js").TimelineItem[] }): void {
      publish({ type: "stopping", chatId, transcript });
    },
    all(): readonly Readonly<ProjectChatFacts>[] { return membership.map((id) => chats.get(id)!).filter(Boolean); },
    chat(chatId: string): Readonly<ProjectChatFacts> | undefined { return chats.get(chatId); },
    subscribe(callback: (event: ProjectFactEvent) => void): () => void {
      if (disposed) throw new Error("project facts disposed");
      return subscribers.on(callback);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      detach();
      unsubscribeRegistry?.();
      subscribers.clear();
    },
  };
}
export type ProjectFacts = ReturnType<typeof createProjectFacts>;
