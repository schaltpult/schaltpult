// Shared predicates over a chat's live owner generation. Pure: type-only
// imports, no DOM/vscode/node. Call sites pass only the runtime facts they
// actually read; deliberate omissions are explicit options, never accidental.

import type { LifecycleState } from "../connection/lifecycle.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import type { ChatConnection, GenerationOwner } from "./chatTypes.js";

/** What `liveOwner`/`boundOwner`/`connectedOwner` read. */
export type LiveOwnerRuntime = {
  readonly owns: (owner: GenerationOwner) => boolean;
  /** Absent = the runtime has no separate disposed fact. */
  readonly isDisposed?: () => boolean;
};

/** What a readiness predicate additionally reads. */
export type OwnerRuntime = LiveOwnerRuntime & {
  readonly lifecycle: () => LifecycleState;
  readonly binding: () => SessionBinding;
};

export type CurrentOwnerRuntime = OwnerRuntime & {
  current(): GenerationOwner | undefined;
};

export type ConnectedOwner = GenerationOwner & { readonly connection: ChatConnection };
export type BoundOwner = ConnectedOwner & { readonly sessionId: string };

/** The owner is the chat's live generation and the chat is not disposed. */
export function liveOwner(
  runtime: LiveOwnerRuntime,
  owner: GenerationOwner | undefined,
): owner is GenerationOwner {
  return owner !== undefined && runtime.owns(owner) && runtime.isDisposed?.() !== true;
}

/** Neither side aborted the owner's connection. */
export function connectionAlive(
  owner: Pick<GenerationOwner, "connection" | "cancellation">,
): boolean {
  return owner.connection !== undefined
    && !owner.connection.peer.signal.aborted
    && !owner.cancellation.signal.aborted;
}

/** Live owner with a connection (a session id is not required yet). */
export function connectedOwner(
  runtime: LiveOwnerRuntime,
  owner: GenerationOwner | undefined,
): owner is ConnectedOwner {
  return liveOwner(runtime, owner) && owner.connection !== undefined;
}

/** Live owner bound to a session on its connection. */
export function boundOwner(
  runtime: LiveOwnerRuntime,
  owner: GenerationOwner | undefined,
  options: { readonly alive?: boolean } = {},
): owner is BoundOwner {
  if (!connectedOwner(runtime, owner) || owner.sessionId === undefined) return false;
  if (options.alive === true && !connectionAlive(owner)) return false;
  return true;
}

export type ReadyEstablishedOptions = {
  /** The connection and session must be bound (default true). */
  readonly bound?: boolean;
  /** The connection must not be aborted (default true; ignored when bound is false). */
  readonly connectionAlive?: boolean;
  /** Lifecycle phase must be ready (default true). */
  readonly lifecycleReady?: boolean;
  /** Binding state must be established (default true). */
  readonly established?: boolean;
};

/** Live, bound to a session, established and ready. Each conjunct a caller
 * deliberately omits is named in `options`. */
export function readyEstablished(
  runtime: OwnerRuntime,
  owner: GenerationOwner | undefined,
  options?: ReadyEstablishedOptions & { readonly bound?: true },
): owner is BoundOwner;
export function readyEstablished(
  runtime: OwnerRuntime,
  owner: GenerationOwner | undefined,
  options: ReadyEstablishedOptions & { readonly bound: false },
): owner is GenerationOwner;
export function readyEstablished(
  runtime: OwnerRuntime,
  owner: GenerationOwner | undefined,
  options: ReadyEstablishedOptions,
): owner is GenerationOwner;
export function readyEstablished(
  runtime: OwnerRuntime,
  owner: GenerationOwner | undefined,
  options: ReadyEstablishedOptions = {},
): owner is GenerationOwner {
  const {
    bound = true,
    connectionAlive: requireAlive = true,
    lifecycleReady = true,
    established = true,
  } = options;
  if (!liveOwner(runtime, owner)) return false;
  if (bound && !boundOwner(runtime, owner, { alive: requireAlive })) return false;
  if (lifecycleReady && runtime.lifecycle().phase !== "ready") return false;
  if (established && runtime.binding().state !== "established") return false;
  return true;
}

/** The runtime's current owner when it satisfies `readyEstablished`. */
export function readyOwner(
  runtime: CurrentOwnerRuntime,
  options?: ReadyEstablishedOptions & { readonly bound?: true },
): BoundOwner | undefined;
export function readyOwner(
  runtime: CurrentOwnerRuntime,
  options: ReadyEstablishedOptions & { readonly bound: false },
): GenerationOwner | undefined;
export function readyOwner(
  runtime: CurrentOwnerRuntime,
  options: ReadyEstablishedOptions,
): GenerationOwner | undefined;
export function readyOwner(
  runtime: CurrentOwnerRuntime,
  options: ReadyEstablishedOptions = {},
): GenerationOwner | undefined {
  const owner = runtime.current();
  return owner !== undefined && readyEstablished(runtime, owner, options) ? owner : undefined;
}
