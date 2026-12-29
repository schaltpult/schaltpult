// Full-surface MessageCenter fake: every production method exists so a handler
// that starts calling clearScope/snapshot/clearTab/dismiss/get fails at compile
// time instead of at runtime. Raises and clears are recorded for assertions.
import type { MessageCenter, RaiseOptions } from "../../src/messages/messageCenter.js";
import type { MessageCode, MessageScope, UserMessage } from "../../src/messages/model.js";

export type MessageRaiseCall = {
  code: MessageCode;
  scope: MessageScope;
  params: unknown;
  opts: RaiseOptions | undefined;
};

export type MessageDismissCall = { key: string; episode: number | undefined };
export type MessageSnapshotView = Parameters<MessageCenter["snapshot"]>[0];

export type FakeMessageCenter = MessageCenter & {
  readonly raised: MessageRaiseCall[];
  readonly cleared: string[];
  readonly clearedScopes: MessageScope[];
  readonly clearedTabs: string[];
  readonly dismissed: MessageDismissCall[];
  readonly snapshotViews: MessageSnapshotView[];
  readonly getKeys: string[];
};

export function createFakeMessageCenter(): FakeMessageCenter {
  const raised: MessageRaiseCall[] = [];
  const cleared: string[] = [];
  const clearedScopes: MessageScope[] = [];
  const clearedTabs: string[] = [];
  const dismissed: MessageDismissCall[] = [];
  const snapshotViews: MessageSnapshotView[] = [];
  const getKeys: string[] = [];
  const center = {
    raise(code: MessageCode, scope: MessageScope, ...rest: [params?: unknown, opts?: RaiseOptions]): UserMessage | undefined {
      const [params, opts] = rest;
      raised.push({ code, scope, params, opts });
      return undefined;
    },
    clear(key: string): boolean {
      cleared.push(key);
      return false;
    },
    clearScope(scope: MessageScope): number {
      clearedScopes.push(scope);
      return 0;
    },
    snapshot(view: MessageSnapshotView): UserMessage[] {
      snapshotViews.push(view);
      return [];
    },
    clearTab(tabId: string): number {
      clearedTabs.push(tabId);
      return 0;
    },
    dismiss(key: string, episode?: number): boolean {
      dismissed.push({ key, episode });
      return false;
    },
    get(key: string): UserMessage | undefined {
      getKeys.push(key);
      return undefined;
    },
  } satisfies MessageCenter;
  return {
    ...center,
    raised,
    cleared,
    clearedScopes,
    clearedTabs,
    dismissed,
    snapshotViews,
    getKeys,
  };
}
