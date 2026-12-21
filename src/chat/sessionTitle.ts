// The user's rename on its way to the agent (`session/set_title`). One chat
// sends at most one request at a time and keeps only the newest waiting title,
// so a slow answer to an older rename can never win over a newer one.

import type { GenerationOwner } from "./chatTypes.js";
import type { AcpPeer } from "../protocol/peer.js";
import { chatDebug, chatLog } from "./chatDebug.js";
import type { Log } from "../util/log.js";

/** The agent stored a title (possibly normalized). The receiver decides what
 * to show around `adopt`, which announces the new session title. */
export type TitleStored = (stored: string, adopt: () => void) => void;

/** The title stays local (no capability or a refusal): the receiver may
 * persist it without adopting it as the agent's session title. */
export type TitleLocal = (title: string) => void;

export type SessionTitleSyncCtx = {
  readonly deps: { readonly log: Log };
  readonly owns: (owner: GenerationOwner) => boolean;
  current(): GenerationOwner | undefined;
  /** True while the chat's session is established on the current connection. */
  established(): boolean;
  /** Adopt the stored title as the session title and publish it. */
  adopt(stored: string): void;
  /** The agent refused the title; the local name stays. */
  refused(error: unknown): void;
};

export type SessionTitleSync = {
  set(title: string, onStored: TitleStored, onLocal?: TitleLocal): void;
  /** Send the waiting title, if the session can take it now. */
  flush(): void;
  /** The chat closed: drop every pending and in-flight title request. */
  dispose(): void;
};

export function createSessionTitleSync(ctx: SessionTitleSyncCtx): SessionTitleSync {
  type Request = { title: string; onStored: TitleStored; onLocal?: TitleLocal };
  type InFlight = { readonly owner: GenerationOwner; readonly request: Request; readonly token: number };

  let waiting: Request | undefined;
  let inFlight: InFlight | undefined;
  let nextToken = 0;
  let disposed = false;

  function connectionAlive(owner: GenerationOwner): boolean {
    return owner.connection !== undefined
      && !owner.connection.peer.signal.aborted
      && !owner.cancellation.signal.aborted;
  }

  function ready(owner: GenerationOwner): boolean {
    if (!ctx.owns(owner) || !ctx.established() || !connectionAlive(owner)) return false;
    return owner.sessionId !== undefined;
  }

  function finish(token: number): void {
    if (inFlight?.token !== token) return;
    inFlight = undefined;
    flush();
  }

  function flush(): void {
    if (disposed) return;
    const owner = ctx.current();
    if (owner === undefined || !ctx.owns(owner)) return;
    // A request whose connection went away is retried on the next established
    // session, unless a newer rename already replaced it.
    if (inFlight !== undefined && !ctx.owns(inFlight.owner)) {
      if (waiting === undefined) waiting = inFlight.request;
      inFlight = undefined;
    }
    if (waiting === undefined || inFlight !== undefined) return;
    if (!ready(owner)) return;
    const request = waiting;
    waiting = undefined;
    if (owner.capabilities?.sessionTitle !== true) {
      chatDebug(ctx.deps, owner.identity, "session/set_title is not advertised: the title stays local");
      request.onLocal?.(request.title);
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
      if (inFlight?.token !== token) return; // superseded/abandoned: silent
      if (!ctx.owns(owner) || peer.signal.aborted) {
        // The connection died under the request: retry on the next established session.
        if (waiting === undefined) waiting = request;
        return;
      }
      if (waiting !== undefined) return; // a newer rename is waiting: silent
      chatLog(ctx.deps, owner.identity, "warn", `session/set_title refused (${error instanceof Error ? error.name : typeof error})`);
      request.onLocal?.(request.title);
      ctx.refused(error);
      return;
    }
    if (inFlight?.token !== token) return; // superseded/abandoned: silent
    if (!ctx.owns(owner) || peer.signal.aborted) {
      if (waiting === undefined) waiting = request;
      return;
    }
    if (waiting !== undefined) return; // a newer rename wins; this answer is stale
    chatDebug(ctx.deps, owner.identity, "session/set_title stored");
    request.onStored(stored, () => ctx.adopt(stored));
  }

  return {
    set(title, onStored, onLocal) {
      if (disposed) return;
      waiting = { title, onStored, ...(onLocal !== undefined ? { onLocal } : {}) };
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
