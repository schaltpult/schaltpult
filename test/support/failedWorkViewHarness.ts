// Shared fixture for the compiled `createFailedWorkView` suites: the DOM tree
// the view owns, the callbacks it posts to, a live flag and the Escape rig.
import {
  createFailedWorkView,
  type DiscardTarget,
  type FailedWorkRow,
  type FailedWorkView,
  type RecoverTarget,
  type RetryTarget,
} from "../../src/webapp/failedWorkView.js";
import { createFailedWorkStore } from "../../src/application/failedWork.js";
import {
  asHTMLElement,
  minimalContext,
  withGlobalDocument,
  type Element as FakeElement,
  type MinimalContext,
} from "./fakeDom.js";

/** A failed-work row; tests override the fields they exercise. */
export function failedWorkRow(itemId: string, extra: Partial<FailedWorkRow> = {}): FailedWorkRow {
  return {
    itemId,
    sequence: 1,
    text: "line one",
    attachments: [],
    outcome: "failed",
    ...extra,
  };
}

/** The base row `createFailedWorkStore().add` is seeded with. */
export function failedWorkStoreSeed(
  overrides: Partial<Parameters<ReturnType<typeof createFailedWorkStore>["add"]>[0]> = {},
): Parameters<ReturnType<typeof createFailedWorkStore>["add"]>[0] {
  return {
    projectId: "p",
    chatId: "c",
    actionId: "a1",
    agentName: "Smoke",
    text: "hello",
    attachments: [],
    outcome: "failed",
    via: "queued",
    reason: "agent refused",
    ...overrides,
  };
}

export type EscapeRig = {
  open: boolean;
  handler: (() => boolean) | undefined;
  registerEscape(handler: () => boolean): () => void;
  release(): void;
  fire(): boolean;
};

function escapeRig(): EscapeRig {
  const rig: EscapeRig = {
    open: false,
    handler: undefined,
    registerEscape(handler) {
      rig.open = true;
      rig.handler = handler;
      return () => rig.release();
    },
    release() {
      rig.open = false;
      rig.handler = undefined;
    },
    fire() {
      return rig.handler === undefined ? false : rig.handler();
    },
  };
  return rig;
}

export type FailedWorkHarnessOptions = {
  /** Provide `onRetry`, so uncertain rows render the Retry control. */
  retry?: boolean;
  /** Initial liveness (default true). */
  live?: boolean;
  /** Provide the Escape-stack registration (default absent). */
  escape?: boolean;
};

export type FailedWorkHarness = {
  env: MinimalContext;
  section: FakeElement;
  list: FakeElement;
  overflow: FakeElement;
  status: FakeElement;
  fallback: FakeElement;
  view: FailedWorkView;
  recovered: RecoverTarget[];
  discarded: DiscardTarget[];
  retried: RetryTarget[];
  live: { value: boolean };
  escape: EscapeRig;
};

function buildHarness(options: FailedWorkHarnessOptions): { env: MinimalContext; harness: FailedWorkHarness } {
  const env = minimalContext();
  const doc = env.document;
  const section = doc.createElement("section");
  section.id = "failed-work";
  section.hidden = true;
  const list = doc.createElement("ul");
  list.id = "failed-work-list";
  const overflow = doc.createElement("p");
  overflow.hidden = true;
  const status = doc.createElement("p");
  const fallback = doc.createElement("button");
  fallback.id = "new-conversation";
  section.append(list, overflow);
  env.root.append(section, status, fallback);

  let minted = 0;
  const recovered: RecoverTarget[] = [];
  const discarded: DiscardTarget[] = [];
  const retried: RetryTarget[] = [];
  const live = { value: options.live !== false };
  const escape = escapeRig();
  const view = createFailedWorkView({
    section: asHTMLElement(section),
    list: asHTMLElement(list),
    overflow: asHTMLElement(overflow),
    status: asHTMLElement(status),
    mintId: () => `rec-${++minted}`,
    isLive: () => live.value,
    onRecover: (target) => recovered.push(target),
    onDiscard: (target) => discarded.push(target),
    ...(options.retry === true ? { onRetry: (target: RetryTarget) => retried.push(target) } : {}),
    ...(options.escape === true ? { registerEscape: (handler: () => boolean) => escape.registerEscape(handler) } : {}),
    focusFallback: () => asHTMLElement(fallback),
  });
  return {
    env,
    harness: { env, section, list, overflow, status, fallback, view, recovered, discarded, retried, live, escape },
  };
}

/** Build the failed-work view fixture (the caller owns the global document). */
export function createFailedWorkHarness(options: FailedWorkHarnessOptions = {}): FailedWorkHarness {
  return buildHarness(options).harness;
}

/** Run `run` with the harness document installed; clears the view afterwards. */
export function withFailedWorkHarness(
  run: (harness: FailedWorkHarness) => void,
  options: FailedWorkHarnessOptions = {},
): void {
  const { env, harness } = buildHarness(options);
  withGlobalDocument(env, () => {
    try {
      run(harness);
    } finally {
      harness.view.clear();
    }
  });
}
