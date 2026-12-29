// Shared attention-controller world: fake owner/member maps, presenter modes and
// resolver queue. Controller and reachability suites keep only their assertions.
import type { AttentionController, ChatAttention } from "../../src/host/attentionController.js";
import { createAttentionController } from "../../src/host/attentionController.js";
import { noopLog } from "../../src/util/log.js";
import { sinkLog } from "./recordingLog.js";

export type PresenterMode = "ok" | "throw" | "reject" | "absent";

export type AttentionWorldOptions = {
  presenter?: PresenterMode;
  /** false: no chat is a registry member (`chatIds` returns []). */
  member?: boolean;
  access?: Record<string, "available" | "unavailable">;
  cancelResult?: (chatId: string, interactionId: string, generation: number) => boolean;
  openResult?: (chatId: string) => boolean;
  log?: (line: string) => void;
};

export type AttentionWorld = {
  chats: Map<string, ChatAttention>;
  members: Set<string>;
  shown: { message: string; actions: string[] }[];
  errors: { chatId: string; error: unknown }[];
  cancels: { chatId: string; interactionId: string; generation: number }[];
  opened: string[];
  logs: string[];
  mode: { presenter: PresenterMode };
  access: Record<string, "available" | "unavailable">;
  cancelResult: (chatId: string, interactionId: string, generation: number) => boolean;
  openResult: (chatId: string) => boolean;
  set(chatId: string, patch: Partial<ChatAttention>): void;
  /** Observation for an id that is NOT a registry member (discovery target). */
  observeOnly(chatId: string, patch: Partial<ChatAttention>): void;
  /** Convenience: n hidden pending interactions [id-1..id-n]. */
  pending(chatId: string, n: number): void;
  drop(chatId: string): void;
  resolve(choice: string | undefined): void;
  outstanding(): number;
  readonly ctl: AttentionController;
};

export function attentionWorld(options: AttentionWorldOptions = {}): AttentionWorld {
  const chats = new Map<string, ChatAttention>();
  const members = new Set<string>();
  const shown: { message: string; actions: string[] }[] = [];
  const errors: { chatId: string; error: unknown }[] = [];
  const cancels: { chatId: string; interactionId: string; generation: number }[] = [];
  const opened: string[] = [];
  const logs: string[] = [];
  const resolvers: ((choice: string | undefined) => void)[] = [];
  const mode = { presenter: options.presenter ?? "ok" as PresenterMode };
  const member = options.member ?? true;
  const world: AttentionWorld = {
    chats, members, shown, errors, cancels, opened, logs, mode,
    access: options.access ?? {},
    cancelResult: options.cancelResult ?? (() => true),
    openResult: options.openResult ?? (() => true),
    set(chatId, patch) {
      members.add(chatId);
      chats.set(chatId, {
        chatId,
        generation: 1,
        requests: 0,
        signIn: false,
        displayed: false,
        displayedInteractionIds: [],
        interactionIds: [],
        ...chats.get(chatId),
        ...patch,
      });
    },
    observeOnly(chatId, patch) {
      chats.set(chatId, {
        chatId,
        generation: 1,
        requests: 0,
        signIn: false,
        displayed: false,
        displayedInteractionIds: [],
        interactionIds: [],
        ...chats.get(chatId),
        ...patch,
      });
    },
    pending(chatId, n) {
      world.set(chatId, {
        interactionIds: Array.from({ length: n }, (_, i) => `${chatId}-id-${i + 1}`),
        requests: n,
      });
    },
    drop(chatId) {
      members.delete(chatId);
      chats.delete(chatId);
    },
    resolve(choice) {
      const settle = resolvers.shift();
      if (settle) settle(choice);
    },
    outstanding: () => resolvers.length,
    get ctl() { return ctl; },
  };
  let ctl!: AttentionController;
  ctl = createAttentionController({
    chatIds: () => (member ? [...members] : []),
    observe: (chatId) => chats.get(chatId),
    show: mode.presenter === "absent"
      ? undefined
      : (message, actions) => {
          if (mode.presenter === "throw") throw new Error("presenter unavailable");
          shown.push({ message, actions: [...actions] });
          return mode.presenter === "reject"
            ? Promise.reject(new Error("presenter rejected"))
            : new Promise<string | undefined>((resolve) => {
                resolvers.push(resolve);
              });
        },
    open: (chatId) => {
      if (!world.openResult(chatId)) return false;
      opened.push(chatId);
      return true;
    },
    titleOf: (chatId) => `Conversation ${chatId}`,
    chatAccess: (chatId) => world.access[chatId] ?? "available",
    cancelInteraction: (chatId, interactionId, generation) => {
      const ok = world.cancelResult(chatId, interactionId, generation);
      if (!ok) return false;
      cancels.push({ chatId, interactionId, generation });
      const obs = chats.get(chatId);
      if (obs) {
        world.set(chatId, {
          interactionIds: obs.interactionIds.filter((id) => id !== interactionId),
          requests: obs.requests - 1,
        });
      }
      return true;
    },
    onPresenterError: (error, chatId) => errors.push({ chatId, error }),
    log: options.log === undefined ? sinkLog((line) => logs.push(line)) : sinkLog(options.log),
  });
  return world;
}
