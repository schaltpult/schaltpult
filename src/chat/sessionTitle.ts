// The user's rename on its way to the agent (`session/set_title`). One chat
// sends at most one request at a time and keeps only the newest waiting title,
// so a slow answer to an older rename can never win over a newer one.

import type { GenerationOwner } from "./chatTypes.js";
import type { AcpPeer } from "../protocol/peer.js";
import { chatDebug, chatLog } from "./chatDebug.js";
import type { Log } from "../util/log.js";
import { liveOwner, readyEstablished, type OwnerRuntime } from "./ownerFacts.js";

/** One rename's outcome; mission control (adoption, notice, local persistence)
 * stays in the receiver. */
export type TitleResult =
  | { kind: "stored"; title: string }
  | { kind: "local"; title: string }
  | { kind: "refused"; title: string; error: unknown };

/** Receives the outcome; an optional returned cleanup runs after the stored
 * title is adopted (the receiver may stage its local overlay before adoption). */
export type TitleResultHandler = (result: TitleResult) => void | (() => void);

type SessionTitleSyncCtx = OwnerRuntime & {
  readonly deps: { readonly log: Log };
  current(): GenerationOwner | undefined;
  /** Adopt the stored title as the session title and publish it. */
  adopt(stored: string): void;
  /** The agent refused the title; the local name stays. */
  refused(error: unknown): void;
};

type SessionTitleSync = {
  set(title: string, onResult: TitleResultHandler): void;
  /** Send the waiting title, if the session can take it now. */
  flush(): void;
  /** The chat closed: drop every pending and in-flight title request. */
  dispose(): void;
};

export function createSessionTitleSync(ctx: SessionTitleSyncCtx): SessionTitleSync {
  type Request = { title: string; onResult: TitleResultHandler };
  type InFlight = { readonly owner: GenerationOwner; readonly request: Request; readonly token: number };

  let waiting: Request | undefined;
  let inFlight: InFlight | undefined;
  let nextToken = 0;
  let disposed = false;

  function ready(owner: GenerationOwner): boolean {
    // No lifecycle check here: the established binding is the gate.
    return readyEstablished(ctx, owner, { lifecycleReady: false });
  }

  function finish(token: number): void {
    if (inFlight?.token !== token) return;
    inFlight = undefined;
    flush();
  }

  function flush(): void {
    if (disposed) return;
    const owner = ctx.current();
    if (owner === undefined || !liveOwner(ctx, owner)) return;
    // A request whose connection went away is retried on the next established
    // session, unless a newer rename already replaced it.
    if (inFlight !== undefined && !liveOwner(ctx, inFlight.owner)) {
      if (waiting === undefined) waiting = inFlight.request;
      inFlight = undefined;
    }
    if (waiting === undefined || inFlight !== undefined) return;
    if (!ready(owner)) return;
    const request = waiting;
    waiting = undefined;
    if (owner.capabilities?.sessionTitle !== true) {
      chatDebug(ctx.deps, owner.identity, "session/set_title is not advertised: the title stays local");
      request.onResult({ kind: "local", title: request.title });
      return;
    }
    const connection = owner.connection!;
    const sessionId = owner.sessionId!;
    const token = ++nextToken;
    inFlight = { owner, request, token };
    void (async () => {
      try {
        await send(owner, connection.peer, sessionId, request, token);
      } catch (error) {
        // A host callback failed; never leave an unhandled rejection behind.
        chatDebug(ctx.deps, owner.identity, `session/set_title handling failed (${error instanceof Error ? error.name : typeof error})`);
      } finally {
        finish(token);
      }
    })();
  }

  /** True when this answer must stop: superseded/abandoned, requeued after a
   * dead connection, or overtaken by a newer waiting rename. */
  function supersededOrRequeue(
    owner: GenerationOwner,
    peer: AcpPeer,
    request: Request,
    token: number,
  ): boolean {
    if (inFlight?.token !== token) return true; // superseded/abandoned: silent
    if (!liveOwner(ctx, owner) || peer.signal.aborted) {
      // The connection died under the request: retry on the next established session.
      if (waiting === undefined) waiting = request;
      return true;
    }
    return waiting !== undefined; // a newer rename is waiting/winning: silent
  }

  async function send(
    owner: GenerationOwner,
    peer: AcpPeer,
    sessionId: string,
    request: Request,
    token: number,
  ): Promise<void> {
    let stored: string;
    try {
      stored = await peer.setTitle(sessionId, request.title, owner.cancellation.signal);
    } catch (error) {
      if (supersededOrRequeue(owner, peer, request, token)) return;
      chatLog(ctx.deps, owner.identity, "warn", `session/set_title refused (${error instanceof Error ? error.name : typeof error})`);
      request.onResult({ kind: "refused", title: request.title, error });
      ctx.refused(error);
      return;
    }
    if (supersededOrRequeue(owner, peer, request, token)) return;
    chatDebug(ctx.deps, owner.identity, "session/set_title stored");
    // Adoption policy lives here: the agent's stored title always wins. The
    // receiver stages its local overlay first and its cleanup runs after.
    const after = request.onResult({ kind: "stored", title: stored });
    ctx.adopt(stored);
    after?.();
  }

  return {
    set(title, onResult) {
      if (disposed) return;
      waiting = { title, onResult };
      flush();
    },
    flush,
    dispose() {
      disposed = true;
      waiting = undefined;
      inFlight = undefined;
    },
  };
}
