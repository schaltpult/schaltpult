// Shared MessageCenter harness: an injected clock, a real in-memory dismissal
// store, published frame/target capture, and the frame-family predicate.
import {
  createMessageCenter,
  type MessageCenter,
  type MessageFrame,
  type PublishTarget,
} from "../../src/messages/messageCenter.js";
import { createMemoryDismissalStore } from "./memoryDismissals.js";
import type { DismissalSet } from "../../src/messages/dismissals.js";

export type CenterHarnessOptions = {
  /** Initial clock (ms); defaults to 1_000_000. */
  now?: number;
  /** Receives every published frame and its target. */
  publish?: (frame: MessageFrame, target: PublishTarget | undefined) => void;
};

export type CenterHarness = {
  center: MessageCenter;
  dismissals: DismissalSet;
  /** Every published frame, in order. */
  frames: MessageFrame[];
  /** Every published frame with its target (target omitted when undefined). */
  published: Array<{ frame: MessageFrame; target?: PublishTarget }>;
  now(): number;
  advance(ms: number): void;
};

export function createCenterHarness(options: CenterHarnessOptions = {}): CenterHarness {
  let at = options.now ?? 1_000_000;
  const dismissals = createMemoryDismissalStore(() => at);
  const frames: MessageFrame[] = [];
  const published: Array<{ frame: MessageFrame; target?: PublishTarget }> = [];
  const center = createMessageCenter({
    now: () => at,
    dismissals,
    publish: (frame, target) => {
      frames.push(frame);
      published.push(target === undefined ? { frame } : { frame, target });
      options.publish?.(frame, target);
    },
  });
  return {
    center,
    dismissals,
    frames,
    published,
    now: () => at,
    advance: (ms: number) => { at += ms; },
  };
}

/** A MessageCenter whose frames publish straight into a renderer's `receive`. */
export function publishingCenter(
  render: { receive(frame: MessageFrame): void },
  options: { now?: number } = {},
): MessageCenter {
  return createCenterHarness({
    ...(options.now === undefined ? {} : { now: options.now }),
    publish: (frame) => { render.receive(frame); },
  }).center;
}

export const isMessageFrame = (frame: Record<string, unknown>): boolean =>
  frame.t === "message/set" || frame.t === "message/clear" || frame.t === "messages";
