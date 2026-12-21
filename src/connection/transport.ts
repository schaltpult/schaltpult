// The ONLY module performing the Node → Web stream cast for agent transports
// (Readable.toWeb / Writable.toWeb), per Pattern 1. Also hosts the optional
// traffic tap; frames are only observed when the caller installs one.

import { Readable, Writable } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { ndJsonStream, type Stream } from "@agentclientprotocol/sdk/unstable";

export type TrafficDirection = "client->agent" | "agent->client";
export type TrafficTap = (direction: TrafficDirection, frame: string) => void;

/** The byte-level child stdio pair (with the optional traffic tap). Both
 * protocol entrypoints frame these bytes as NDJSON; the byte handling stays
 * here so the v2 layer can use its own `ndJsonStream` type. */
export type AgentStdio = {
  writable: WritableStream<Uint8Array>;
  readable: ReadableStream<Uint8Array>;
};

export function agentStdio(child: ChildProcess, tap?: TrafficTap): AgentStdio {
  if (!child.stdin || !child.stdout) {
    throw new Error("connect transport: child has no piped stdio");
  }
  let writable: WritableStream<Uint8Array> = Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>;
  let readable: ReadableStream<Uint8Array> = Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>;
  if (tap) {
    writable = tappingWritable(writable, "client->agent", tap);
    readable = readable.pipeThrough(tappingTransform("agent->client", tap));
  }
  return { writable, readable };
}

export function connectTransport(child: ChildProcess, tap?: TrafficTap): Stream {
  const { writable, readable } = agentStdio(child, tap);
  return ndJsonStream(writable, readable);
}

function tappingWritable(
  inner: WritableStream<Uint8Array>,
  direction: TrafficDirection,
  tap: TrafficTap,
): WritableStream<Uint8Array> {
  const state = newObservationState(direction, tap);
  const writer = inner.getWriter();
  return new WritableStream<Uint8Array>({
    write(chunk) {
      observeChunk(state, chunk);
      return writer.write(chunk);
    },
    close: () => {
      finishObservation(state);
      return writer.close();
    },
    abort: (reason) => {
      discardObservation(state);
      return writer.abort(reason);
    },
  });
}

function tappingTransform(
  direction: TrafficDirection,
  tap: TrafficTap,
): TransformStream<Uint8Array, Uint8Array> {
  const state = newObservationState(direction, tap);
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      observeChunk(state, chunk);
      controller.enqueue(chunk);
    },
    flush: () => {
      finishObservation(state);
    },
  });
}

function observeChunk(
  state: TrafficObservationState,
  chunk: Uint8Array,
): void {
  if (state.finished) return;
  const text = state.partial + state.decoder.decode(chunk, { stream: true });
  const lines = text.split("\n");
  state.partial = lines.pop() ?? "";
  for (const line of lines) {
    if (line.length > 0) state.tap(state.direction, line);
  }
}

/**
 * Private per-direction observation state: a persistent UTF-8 decoder plus the
 * unterminated line, with one-shot completion so a final diagnostic fragment
 * is flushed exactly once and never duplicated.
 */
type TrafficObservationState = {
  decoder: TextDecoder;
  partial: string;
  finished: boolean;
  direction: TrafficDirection;
  tap: TrafficTap;
};

function newObservationState(direction: TrafficDirection, tap: TrafficTap): TrafficObservationState {
  return { decoder: new TextDecoder(), partial: "", finished: false, direction, tap };
}

function finishObservation(state: TrafficObservationState): void {
  if (state.finished) return;
  state.finished = true;
  const text = state.partial + state.decoder.decode();
  state.partial = "";
  // Final unterminated diagnostic fragment: raw text, no synthetic frame.
  if (text.length > 0) state.tap(state.direction, text);
}

/** Abort/cancel: discard incomplete observation state, never present it as a completed frame. */
function discardObservation(state: TrafficObservationState): void {
  state.finished = true;
  state.partial = "";
}
