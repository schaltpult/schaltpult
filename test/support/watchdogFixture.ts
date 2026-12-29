// Shared watchdog test fixture: the manual-clock ports, the subagent tree
// fixture wired to the real TurnWatchdog, and the progress/frame helpers.
import type { PromptRequest, PromptResponse, SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { ChatAggregate } from "../../src/chat/chatTypes.js";
import {
  createTurnWatchdog,
  DEFAULT_INACTIVITY_WARNING_SECONDS,
  type InactivityPolicy,
  type ProgressSignal,
  type TurnHealth,
  type TurnWatchdog,
  type WatchdogIdentity,
  type WatchdogTurnState,
} from "../../src/host/turnWatchdog.js";
import { createMockAgent } from "../mocks/agent.js";
import { manualPorts, type ManualTimer } from "./manualTimer.js";
import { makeTreeFixture, waitFor, type TreeFixture } from "./sessionTreeHarness.js";
import { settle } from "./ticks.js";

export const THRESHOLD_MS = DEFAULT_INACTIVITY_WARNING_SECONDS * 1000;

export type ProgressRecord = { identity: WatchdogIdentity; signal: ProgressSignal };

/** A complete inert TurnWatchdog double: every member a no-op, health healthy. */
export function inertWatchdog(): TurnWatchdog {
  return {
    configure: () => {},
    turnState: () => {},
    progress: () => {},
    descendantWait: () => {},
    settle: () => {},
    retire: () => {},
    health: () => ({ state: "healthy" }),
    dispose: () => {},
  };
}

/** Forward every TurnWatchdog member, observing progress and dispose. */
export function wrapWatchdog(
  wd: TurnWatchdog,
  hooks: { onProgress?: (record: ProgressRecord) => void; onDispose?: () => void } = {},
): TurnWatchdog {
  return {
    configure: (policy: InactivityPolicy) => wd.configure(policy),
    turnState: (identity: WatchdogIdentity, turn: WatchdogTurnState) => wd.turnState(identity, turn),
    progress: (identity: WatchdogIdentity, signal: ProgressSignal) => {
      hooks.onProgress?.({ identity, signal });
      return wd.progress(identity, signal);
    },
    descendantWait: (scope: { generation: number }, waiting: boolean) => wd.descendantWait(scope, waiting),
    settle: () => wd.settle(),
    retire: () => wd.retire(),
    health: () => wd.health(),
    dispose: () => {
      hooks.onDispose?.();
      wd.dispose();
    },
  };
}

export type SubagentWatchdogFixture = {
  f: TreeFixture;
  ports: ManualTimer;
  health: TurnHealth[];
  /** Every signal the aggregate forwarded to the real watchdog. */
  signals: ProgressRecord[];
};

export type SubagentWatchdogFixtureOptions = {
  chatId?: string;
  /** Prompt handler override — a deferred one lets a test settle the turn. */
  prompt?: (params: PromptRequest) => Promise<PromptResponse> | PromptResponse;
  /** Policy/port hook run once, before the turn starts. */
  configure?: (watchdog: TurnWatchdog) => void;
};

/** A chat tree fixture whose real watchdog runs on one manual clock. */
export function makeSubagentWatchdogFixture(options: SubagentWatchdogFixtureOptions = {}): SubagentWatchdogFixture {
  const ports = manualPorts();
  const health: TurnHealth[] = [];
  const signals: ProgressRecord[] = [];
  const f = makeTreeFixture(
    createMockAgent({ prompt: options.prompt ?? ((): Promise<PromptResponse> => new Promise(() => {})) }),
    options.chatId ?? "watchdog-subagent",
    {
      createWatchdog: ({ onHealthChange }: { onHealthChange(h: TurnHealth): void }) => {
        const watchdog = createTurnWatchdog(ports, onHealthChange);
        options.configure?.(watchdog);
        return wrapWatchdog(watchdog, { onProgress: (record) => signals.push(record) });
      },
      onTurnHealth: (h: TurnHealth) => health.push(h),
    },
  );
  return { f, ports, health, signals };
}

export const stalledCount = (health: readonly TurnHealth[]): number =>
  health.filter((h) => h.state === "possibly-stalled").length;

export const chunk = (text: string, messageId = "m1"): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } }) as SessionUpdate;

/** Dragnet frames (tool/plan/usage/unknown) are not all in the SDK union. */
export const frame = (update: Record<string, unknown>): SessionUpdate => update as unknown as SessionUpdate;

/** Several event-loop turns — every in-flight ACP frame reaches the aggregate. */
export async function flushFrames(): Promise<void> {
  await settle();
  await settle();
  await settle();
}

/** Start a hanging root turn and wait until the aggregate is running. */
export async function startRunning(target: { chat: ChatAggregate }, text = "root work"): Promise<void> {
  await target.chat.start();
  const sent = target.chat.prompt(text);
  void sent.catch(() => {});
  await flushFrames();
}

/** StartRunning for a pure TurnWatchdog (no aggregate). */
export function startWatchdogTurn(wd: Pick<TurnWatchdog, "turnState">): void {
  wd.turnState({ generation: 1, turnToken: 1 }, { phase: "running", pending: 0 });
}

/** Announce a child (or grandchild) under an enclosing session and wait for it. */
export async function announce(
  f: TreeFixture,
  enclosing: string,
  childSessionId: string,
  expected: number,
  fields: Record<string, unknown> = {},
): Promise<void> {
  f.mock.announceSubagent(enclosing, childSessionId, fields);
  await waitFor(() => f.chat.childNodes().length === expected, `announcement ${childSessionId}`);
}

/** Announce one root child and wait for its node to be routable. */
export async function announceChild(
  f: TreeFixture,
  childSessionId = "child-1",
  fields: Record<string, unknown> = {},
  expected = 1,
): Promise<void> {
  await announce(f, "s1", childSessionId, expected, fields);
}
