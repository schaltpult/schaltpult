// The layered message-bar handle: callbacks bound by whichever surface is
// mounted over the one shared bar.

import type { MessageAnchor, UserMessage } from "../messages/model.js";
import type { BarView, ScopeNames } from "../presentation/messagePlacement.js";
import { createMessageBar, type MessageBar, type MessageBarOptions } from "./messageBar.js";

/**
 * What a mounted surface supplies to a bar it does not own: the same callbacks
 * `createMessageBar` takes, bound after creation. The shell creates one bar for
 * the whole window and binds its own layer; each chat view binds a second layer
 * while it is mounted. Layers stack: `view` merges (a later layer overrides what
 * it names), `names` come from the topmost layer that supplies each one, and an
 * action, dismiss or focus callback reaches every layer, topmost first, so each
 * layer acts only on the messages it owns.
 */
type MessageBarBinding = Pick<MessageBarOptions, "view" | "onAction" | "onDismiss" | "focusField" | "jumpTo" | "goTo"> & {
  names: Partial<ScopeNames>;
};

/** A bar whose callbacks are bound by whoever is mounted over it. */
export type MessageBarHandle = MessageBar & {
  /** Add a layer of callbacks; the returned function removes exactly that layer. */
  bind(binding: MessageBarBinding): () => void;
};

const UNBOUND_NAMES: ScopeNames = {
  project: (projectId) => projectId,
  chat: (chatId) => chatId,
  child: (_chatId, childId) => childId,
  field: (field) => field,
};

/** `createMessageBar` with layered, late-bound callbacks (see `MessageBarHandle`). */
export function createMessageBarHandle(
  options: Pick<MessageBarOptions, "mount" | "now" | "setTimer" | "clearTimer" | "queueTask" | "doc" | "onOpenChange" | "onChange">,
): MessageBarHandle {
  const layers: MessageBarBinding[] = [];
  /** Topmost-first snapshot, rebuilt only when a layer changes. */
  let reversed: MessageBarBinding[] | undefined;
  const top = (): MessageBarBinding[] => (reversed ??= [...layers].reverse());
  const bar = createMessageBar({
    ...options,
    view: () => Object.assign({}, ...layers.map((layer) => layer.view())) as BarView,
    names: {
      project: (projectId) => (top().find((l) => l.names.project)?.names.project ?? UNBOUND_NAMES.project)(projectId),
      chat: (chatId) => (top().find((l) => l.names.chat)?.names.chat ?? UNBOUND_NAMES.chat)(chatId),
      child: (chatId, childId) => (top().find((l) => l.names.child)?.names.child ?? UNBOUND_NAMES.child)(chatId, childId),
      field: (field) => (top().find((l) => l.names.field)?.names.field ?? UNBOUND_NAMES.field)(field),
    },
    onAction: (message: UserMessage, actionId: string) => { for (const layer of top()) layer.onAction(message, actionId); },
    onDismiss: (message: UserMessage) => { for (const layer of top()) layer.onDismiss(message); },
    focusField: (field) => { for (const layer of top()) layer.focusField?.(field); },
    jumpTo: (anchor: Extract<MessageAnchor, { kind: "timeline" }>, message: UserMessage) => { for (const layer of top()) layer.jumpTo?.(anchor, message); },
    goTo: (anchor: Extract<MessageAnchor, { kind: "card" }>) => { for (const layer of top()) layer.goTo?.(anchor); },
  });
  return {
    ...bar,
    bind(next) {
      layers.push(next);
      reversed = undefined;
      bar.refresh();
      return () => {
        const at = layers.indexOf(next);
        if (at < 0) return;
        layers.splice(at, 1);
        reversed = undefined;
        bar.refresh();
      };
    },
  };
}
