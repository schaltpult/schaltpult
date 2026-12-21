// Native VS Code notifications (messages refactor 3B, proposal decision 1).
//
// This module and nothing else is where the host calls `window.show*Message` for
// user messages; an architecture guard enforces that. The ports:
//
//   NativeMessagePort  a message the user must act on, when the panel cannot show it
//                      (hidden panel, or another chat showing), at most once per key
//                      and episode because a native toast cannot be withdrawn; plus
//                      `notifyOutsidePanel` for tree/palette commands that have no
//                      panel to post to (info and error only; success is never native).
//   AttentionPort      the pointer toast for an interactive card, once per episode.
//   ConfirmPort        a confirmation. It is not a message: it asks a question and
//                      returns the answer.
//   DialogPort         a sheet a command opens on purpose (About), not an event.
//
// The window API is injected (`vscode.window` in production) so the decision table
// is unit-tested without a vscode stub.

import type { Severity, UserMessage } from "../messages/model.js";

/** The slice of `vscode.window` this module calls. */
export type NativeWindow = {
  showInformationMessage(text: string, ...rest: Array<string | { modal?: boolean; detail?: string }>): PromiseLike<string | undefined>;
  showWarningMessage(text: string, ...rest: Array<string | { modal?: boolean; detail?: string }>): PromiseLike<string | undefined>;
  showErrorMessage(text: string, ...rest: Array<string | { modal?: boolean; detail?: string }>): PromiseLike<string | undefined>;
};

/** What the panel knows when a message is published. */
export type NativeMessageContext = {
  panelVisible: boolean;
  /** Is this chat the one displayed in the visible panel right now? */
  chatShowing(chatId: string): boolean;
};

export type NativeMessageOptions = {
  window: NativeWindow;
  /** The "Open chat" button: reveal the panel and activate the chat. */
  openChat(chatId: string): void;
  /** A button taken from the message's own actions (by id). */
  runAction?(message: UserMessage, actionId: string): void;
};

export type NativeMessagePort = {
  /** Show a native notification when decision 1 asks for one; true when it did. */
  show(message: UserMessage, context: NativeMessageContext): boolean;
  /** A command with no panel to post to (tree, palette). Success is never native. */
  notifyOutsidePanel(severity: "info" | "error", text: string): void;
};

/** The extra button on a chat-scoped notification. */
export const OPEN_CHAT_LABEL = "Open chat";

/** Notified (key, episode) pairs kept in memory; the oldest are forgotten past this. */
const MAX_NOTIFIED = 500;

/** The chat a message belongs to, for the "is it showing" rule. */
function chatOf(message: UserMessage): string | undefined {
  const scope = message.scope;
  if (scope.kind === "chat") return scope.chatId;
  if (scope.kind === "field") return scope.chatId;
  return undefined;
}

export function createNativeMessagePort(options: NativeMessageOptions): NativeMessagePort {
  const notified = new Set<string>();

  function remember(token: string): void {
    notified.add(token);
    if (notified.size > MAX_NOTIFIED) {
      const oldest = notified.values().next();
      if (!oldest.done) notified.delete(oldest.value);
    }
  }

  function present(severity: Severity): ((text: string, ...items: string[]) => PromiseLike<string | undefined>) | undefined {
    switch (severity) {
      case "error": return (text, ...items) => options.window.showErrorMessage(text, ...items);
      case "warning": return (text, ...items) => options.window.showWarningMessage(text, ...items);
      case "info": return (text, ...items) => options.window.showInformationMessage(text, ...items);
      case "success": return undefined;
    }
  }

  return {
    show(message, context) {
      // Only a message the user must act on, and never a success.
      if (message.needsAction !== true) return false;
      const open = present(message.severity);
      if (open === undefined) return false;
      const chatId = chatOf(message);
      // The panel shows it when the panel is visible and, for a chat message, that
      // chat is the one on screen. Everything else waits in the bar and needs a toast.
      const shownInPanel = context.panelVisible && (chatId === undefined || context.chatShowing(chatId));
      if (shownInPanel) return false;
      // An episode names one occurrence; without one a message is told apart by when it
      // was raised, so a second crash under the same key is not mistaken for the first.
      const token = `${message.key}\u0000${message.episode ?? `at${message.createdAt}`}`;
      if (notified.has(token)) return false;
      remember(token);
      const actions = message.actions ?? [];
      const labels = actions.map((action) => action.label);
      if (chatId !== undefined) labels.push(OPEN_CHAT_LABEL);
      void open(message.text, ...labels).then(
        (picked) => {
          if (picked === undefined) return;
          if (chatId !== undefined && picked === OPEN_CHAT_LABEL) {
            options.openChat(chatId);
            return;
          }
          const action = actions.find((candidate) => candidate.label === picked);
          if (action !== undefined) options.runAction?.(message, action.id);
        },
        () => undefined,
      );
      return true;
    },
    notifyOutsidePanel(severity, text) {
      void (severity === "error" ? options.window.showErrorMessage(text) : options.window.showInformationMessage(text));
    },
  };
}

/**
 * The attention toast: one native notification with buttons, resolving with the
 * picked label. It points at an interactive card (permission, elicitation,
 * sign-in); the attention controller owns the once-per-episode policy.
 */
export type AttentionPort = {
  show(message: string, actions: readonly string[]): Promise<string | undefined>;
};

export function createAttentionPort(window: Pick<NativeWindow, "showInformationMessage">): AttentionPort {
  return {
    show: (message, actions) => Promise.resolve(window.showInformationMessage(message, ...actions)),
  };
}

/**
 * A dialog a command opens deliberately (About): not an event message, so it
 * never waits in the panel's bar and never becomes a bar entry.
 */
export type DialogPort = {
  show(
    message: string,
    options: { modal?: boolean; detail?: string },
    actions?: readonly string[],
  ): Promise<string | undefined>;
};

export function createDialogPort(window: Pick<NativeWindow, "showInformationMessage">): DialogPort {
  return {
    show: (message, options, actions = []) =>
      Promise.resolve(window.showInformationMessage(message, options, ...actions)),
  };
}

export type ConfirmPort = {
  /**
   * Ask a yes/no question. Resolves true only when the user picks `confirmLabel`;
   * dismissing or picking the cancel button resolves false.
   */
  confirm(text: string, confirmLabel: string, options?: { modal?: boolean; detail?: string; cancelLabel?: string }): Promise<boolean>;
};

export function createConfirmPort(window: Pick<NativeWindow, "showWarningMessage">): ConfirmPort {
  return {
    async confirm(text, confirmLabel, options) {
      const items = options?.cancelLabel === undefined ? [confirmLabel] : [confirmLabel, options.cancelLabel];
      const picked = options?.modal === true || options?.detail !== undefined
        ? await window.showWarningMessage(text, { modal: options.modal === true, ...(options.detail === undefined ? {} : { detail: options.detail }) }, ...items)
        : await window.showWarningMessage(text, ...items);
      return picked === confirmLabel;
    },
  };
}

/** A blocking error sheet (`showErrorMessage(..., { modal: true })`). Resolves on any
 * button or dismissal; used where a command must be acknowledged before it goes on
 * (reset-all). */
export type ModalErrorPort = {
  show(text: string): Promise<void>;
};

export function createModalErrorPort(window: Pick<NativeWindow, "showErrorMessage">): ModalErrorPort {
  return {
    show: async (text) => {
      await window.showErrorMessage(text, { modal: true });
    },
  };
}
