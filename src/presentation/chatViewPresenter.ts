import type { ProjectFactEvent, ProjectFacts } from "../application/projectFacts.js";
import type { ChildFactsView, HostMessage } from "../wire/protocol.js";
import { projectSnapshot, projectTurn, replayChatSemantics, type ReplaySteps } from "./chatSemantics.js";

/** The show-chat frame both hosts post. Each host computes its own field
 * sources; the optional fields only one host sets (`showUnseenMarker` on the
 * browser, `composerHeight` and `displayDefaults` in VS Code, the viewport
 * `anchorItemId`/`pinned`) stay named optional fields of the wire frame. The
 * frame keeps the caller's field order. */
type ShowChatFacts = Omit<Extract<HostMessage, { t: "view"; view: "show-chat" }>, "t" | "view">;

export function showChatFrame(facts: ShowChatFacts): Extract<HostMessage, { t: "view"; view: "show-chat" }> {
  return { t: "view", view: "show-chat", ...facts };
}

/** The inputs of the show-child frame both hosts post. `restored` is the
 * browser's refresh-restore marker (the mount must not move focus again);
 * the panel never sets it. */
type ShowChildFacts = {
  chatId: string;
  childId: string;
  cwd: string;
  facts: ChildFactsView;
  unavailable: boolean;
  restored?: boolean;
};

/** The show-child frame both hosts post: the strip facts, no draft, and the
 * `unavailable` / `restored` markers only when set. */
export function showChildFrame(input: ShowChildFacts): Extract<HostMessage, { t: "view"; view: "show-child" }> {
  return {
    t: "view",
    view: "show-child",
    chatId: input.chatId,
    childId: input.childId,
    cwd: input.cwd,
    ...input.facts,
    draft: null,
    ...(input.unavailable ? { unavailable: true as const } : {}),
    ...(input.restored === true ? { restored: true as const } : {}),
  };
}

export type PostSnapshotOptions<T, O> = {
  delivery: ReturnType<typeof createSnapshotDelivery<O>>;
  post: (message: ReturnType<typeof projectSnapshot<T>>) => void;
  install: () => void;
  chatId: string;
  snapshot: { rev: number; items: T };
  firstUnseenItemId: string | null;
  childId?: string;
  viewport?: { anchorItemId?: string; pinned?: boolean };
};

export function createChatViewPresenter() {
  return {
    replay(steps: ReplaySteps): void { replayChatSemantics(steps); },
    replayTurn(chatId: string, state: Parameters<typeof projectTurn>[1], stateWord: string | null, setInProgress: (active: boolean) => void, post: (message: ReturnType<typeof projectTurn>) => void): void {
      setInProgress(state.turn.phase === "running" || state.turn.phase === "waiting" || state.turn.phase === "cancelRequested");
      post(projectTurn(chatId, state, stateWord));
    },
    installSnapshot<T>(delivery: ReturnType<typeof createSnapshotDelivery<T>>, prepare: () => void): void {
      delivery.begin();
      try { prepare(); } finally { delivery.cancel(); }
    },
    postSnapshot<T, O>(options: PostSnapshotOptions<T, O>): void {
      const { delivery, post, install, chatId, snapshot, firstUnseenItemId, childId, viewport } = options;
      post(projectSnapshot(chatId, snapshot, firstUnseenItemId, childId, viewport));
      // 49: the base rev covers every op the snapshot construction flushed.
      delivery.finish(install, { baseRev: snapshot.rev });
    },
  };
}

/** A delivery failure may restore the draft ONLY at the accepted
 * revision — any newer typing (a higher revision) owns the composer and
 * stale text must never be injected over it. */
/** Holds live operations until the corresponding snapshot has been posted.
 * 49: with a `revOf` extractor and `finish(install, { baseRev })`, an
 * operation the snapshot base already covers is never replayed. */
export function createSnapshotDelivery<T>(deliver: (operation: T) => void, revOf?: (operation: T) => number | undefined) {
  let pending: T[] | undefined;
  return {
    begin(): void {
      if (pending !== undefined) throw new Error("snapshot installation already in progress");
      pending = [];
    },
    deliver(operation: T): void {
      if (pending !== undefined) pending.push(operation);
      else deliver(operation);
    },
    finish(install: () => void, options?: { baseRev?: number }): void {
      if (pending === undefined) throw new Error("snapshot installation not started");
      install();
      const baseRev = options?.baseRev;
      while (pending.length > 0) {
        const operation = pending.shift()!;
        if (revOf !== undefined && baseRev !== undefined) {
          const rev = revOf(operation);
          if (rev !== undefined && rev <= baseRev) continue;
        }
        deliver(operation);
      }
      pending = undefined;
    },
    cancel(): void { pending = undefined; },
  };
}

export function subscribeChatOperations(
  facts: Pick<ProjectFacts, "subscribe">,
  deliver: (event: Extract<ProjectFactEvent, { type: "aggregate"; seam: "emit" | "onChildOp" }>) => void,
): () => void {
  return facts.subscribe((event) => {
    if (event.type === "aggregate" && (event.seam === "emit" || event.seam === "onChildOp")) deliver(event);
  });
}
