// Shared fixture for the shared-queue composer suites: mounts the compiled
// chatMount with the browser-only sharedQueue capability through the shared
// fake DOM harness.

import { byRole, Element, pressEnter, requireByClass, requireByRole, typeInto } from "./fakeDom.js";
import type { QueuedPromptView } from "../../src/wire/protocol.js";
import {
  mountChatViewHarness,
  type ChatMountViewHarness,
} from "./chatMountHarness.js";

export type Mounted = ChatMountViewHarness;

export type QueuedItem = QueuedPromptView;

export const SHOW_CHAT = { t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent" } as const;

export function mountChat(options: { sharedQueue: boolean; connection?: string }): Mounted {
  return mountChatViewHarness({
    capabilities: { sharedQueue: options.sharedQueue },
    configure: (env) => {
      if (options.connection !== undefined) env.root.dataset.connection = options.connection;
    },
    prime: SHOW_CHAT,
  });
}

export const inputOf = (root: Element): Element => requireByRole(root, "composer-input", "composer input mounted");

export const sendButton = (root: Element): Element => requireByRole(root, "composer-btn", "composer action button mounted");

export const composerEl = (root: Element): Element => requireByClass(root, "composer", ".composer root mounted");

export const type = typeInto;

export const enter = (input: Element): void => pressEnter(input);

export const frames = (mounted: Mounted, command: string): Record<string, unknown>[] =>
  mounted.sent.filter((message) => message.command === command);

export const stripOf = (root: Element): Element => requireByRole(root, "queue-preview", "queue strip mounted");

export const liveOf = (root: Element): Element => requireByRole(root, "queue-live", "queue live region mounted");

export const chipOf = (root: Element): Element => requireByClass(root, "composer-pending-chip", "queue chip mounted");

export const rowsOf = (root: Element): Element[] =>
  stripOf(root).children.filter((el) => el.classList.contains("queue-item"));

export const rowRemove = (row: Element): Element => requireByClass(row, "queue-remove", "row remove control mounted");

export const pushQueue = (
  mounted: Mounted,
  items: QueuedItem[],
  options: { lastDelta?: string; live?: boolean; paused?: boolean } = {},
): void => {
  mounted.update({
    t: "queued-prompts",
    chatId: "c",
    count: items.filter((item) => item.state === undefined).length,
    items,
    ...(options.lastDelta !== undefined ? { lastDelta: options.lastDelta } : {}),
    ...(options.paused === true ? { paused: true } : {}),
    ...(options.live === true ? { live: true } : {}),
  });
};

export const ITEM_A: QueuedItem = { id: "q1", preview: "first", truncated: false, attachments: 0 };
export const ITEM_B: QueuedItem = { id: "q2", preview: "second", truncated: false, attachments: 2 };
export const ITEM_C: QueuedItem = { id: "q3", preview: "third", truncated: false, attachments: 0 };

export const sendNowOf = (root: Element): Element | undefined => byRole(root, "composer-send-now");
