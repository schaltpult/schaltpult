// What the shared browser/terminal client core needs from its platform. The
// core itself imports no DOM, Node, `vscode` or terminal library; every host
// (`src/webapp/`, `src/tui/`) supplies these.

import type { UserMessage } from "../messages/model.js";

/** `WebSocket.OPEN`, spelled out: a host may use any socket implementation. */
export const SOCKET_OPEN = 1;

/** The wire surface the core needs from one socket. */
export type ClientSocket = {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
};

/** A socket whose events the host reports to the core. */
export type SocketEvents = {
  message(data: string): void;
  close(code: number): void;
};

/** Opens one connection to `/api/stream`. Never throws: a refused connection
 * reports `close`. */
export type OpenClientSocket = (events: SocketEvents) => ClientSocket;

/** Tab-scoped hints. Untrusted on read; a failing write may be ignored. */
export type KeyValueStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type ClientResponse = {
  readonly ok: boolean;
  readonly status: number;
  readonly headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
};

type ClientRequest = {
  method?: "GET" | "POST";
  /** Sent as a JSON body. */
  json?: unknown;
  /** Rejects after this long. */
  timeoutMs?: number;
};

/** One request to the server's own origin, with this client's session. */
export type ClientHttp = (path: string, request?: ClientRequest) => Promise<ClientResponse>;

export type ClientTimers = {
  now(): number;
  schedule(delayMs: number, run: () => void): unknown;
  cancel(handle: unknown): void;
};

/** Search results projected from the latest overview snapshot. */
export type SearchPort = {
  renderResults(): void;
  focusAfterRootReveal(): void;
};

/** Answer/attention focus signals read before and after the renderer sees a frame. */
export type AttentionPort = {
  /** Runs before the renderer sees the frame; the result runs after it. */
  noteFrame(message: Record<string, unknown>): () => void;
  takeFocusAfterOtherAnswer(chatId: string): boolean;
  /** The removed card left focus nowhere; false when the user moved it. */
  focusIsStranded(): boolean;
  focusLosingAnswerTarget?(): void;
};

/** The launcher's in-flight start state. */
export type LauncherPort = {
  isStarting(): boolean;
  hasPendingStart(): boolean;
  setStarting(starting: boolean): void;
  /** False when the form is gone: the notice is shown like any other. */
  reopenAfterFailure(reason: string): boolean;
};

/** The one message bar of a window or terminal. */
export type MessageSurface = {
  set(message: UserMessage): void;
  clear(key: string): void;
  entries(): readonly UserMessage[];
};

/** The connection as the whole client sees it. */
export type SurfaceState = "connecting" | "authorized" | "unauthorized" | "disconnected";
