// The panel's palette commands out of createPanel: the six chat-scoped
// commands (welcome/launcher, switch/stop pickers, cancel current turn) and
// the Set Agent Mode/Model QuickPick over the focused chat's options. The
// picker shares the in-pane setOption state machine through the panel's
// optionsOf projection.

import * as vscode from "vscode";
import type { PanelCommands, PanelHost } from "./panelTypes.js";
import type { OverviewCoordinator } from "../agentOverview/coordinator.js";
import type { ChatAggregate } from "../chat/chatTypes.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { PanelNoticePort } from "./panelNotices.js";
import type { SessionOptionsView } from "../domain/acpProjection.js";
import { LEGACY_MODE_OPTION_ID } from "../domain/acpProjection.js";
import { PRIMARY_STATE_LABELS, rankByAttention } from "../agentOverview/projection.js";
import { findCategoryOption } from "../presentation/sessionOptions.js";
import { projectChatOptions } from "../presentation/chatSemantics.js";
import { clearOptionFailure, raiseFieldFailure } from "../messages/optionFailures.js";
import { cancelLiveTurn, selectSessionOption } from "../application/chatCommands.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";

type PanelCommandsCtx = Pick<PanelHost, "deps" | "post" | "focusChat" | "showWelcome"> & {
  readonly coordinator: OverviewCoordinator;
  readonly notices: PanelNoticePort;
  readonly messageCenter: MessageCenter;
  optionsOf(chatId: string | undefined, chat: ChatAggregate | undefined): SessionOptionsView | null;
  closeChat(chatId: string): Promise<void>;
  openLauncher(fromChatId?: string): void;
};

export function createPanelCommands(ctx: PanelCommandsCtx): { commands: PanelCommands } {
  const { deps, coordinator, notices, messageCenter, optionsOf, post, focusChat, closeChat, showWelcome, openLauncher } = ctx;

  // --- Core six command handlers. ---

  /** "Schaltpult: Set Agent Mode/Model" — a QuickPick over the
   * category's picker values, routed through the SAME setOption state machine
   * as the in-pane panel. */
  async function setAgentOption(kind: "mode" | "model"): Promise<void> {
    const focused = deps.registry.focused();
    const chat = focused?.chat;
    const pickerOf = (options: SessionOptionsView | null): { id: string; values: { value: string; label: string }[] } | undefined => {
      if (options?.source === "configOptions") {
        // The designated selector wins over a sibling in the same panel
        // category (e.g. model_config); array order breaks ties.
        const option = findCategoryOption(options.options, kind);
        if (option !== undefined) {
          return { id: option.id, values: option.values.map((v) => ({ value: v.value, label: v.label })) };
        }
      } else if (options?.source === "modes" && kind === "mode") {
        return { id: LEGACY_MODE_OPTION_ID, values: options.available.map((m) => ({ value: m.id, label: m.name })) };
      }
      return undefined;
    };
    const picker = pickerOf(optionsOf(focused?.chatId, chat));
    if (!focused || !chat || picker === undefined || picker.values.length === 0) {
      // A hidden option is still advertised by the agent: report the definition's filter.
      const advertised = focused === undefined || chat === undefined
        ? undefined
        : pickerOf(projectChatOptions(chat, deps.cachedOptions?.(focused.agentName), undefined));
      const hidden = advertised !== undefined && advertised.values.length > 0;
      notices.notify(
        hidden
          ? (kind === "mode" ? "options.hidden-session" : "options.hidden-model")
          : (kind === "mode" ? "options.none-session" : "options.none-model"),
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      picker.values.map((v) => ({ label: v.label, value: v.value })),
      { placeHolder: COMMAND_COPY[kind === "mode" ? "native.setAgentMode" : "native.setAgentModel"].label },
    );
    if (picked === undefined) return;
    // The same in-pane state machine: clears the old failure, resolves the
    // advertised option name live, posts the rollback frame and returns the
    // field failure for the surface to raise.
    const result = await selectSessionOption(
      chat,
      { chatId: focused.chatId, configId: picker.id, value: picked.value },
      {
        clearFailure: () => clearOptionFailure(messageCenter, focused.chatId),
        post,
      },
    );
    if (result !== undefined) raiseFieldFailure(messageCenter, result.failure);
  }

  function pickChat(
    placeHolder: string,
    options: { subagents: boolean },
  ): Thenable<{ chatId: string; childId?: string } | undefined> {
    // The Quick Pick consumes the projection's attention
    // ranking — needs-input/sign-in > crash/recovery > unread > other,
    // creation order within a group — replacing the label-based ranking.
    const cards = rankByAttention(coordinator.snapshot().cards);
    if (cards.length === 0) {
      // Empty input: harmless message, never an error.
      notices.notify("chats.none-open");
      return Promise.resolve(undefined);
    }
    const items: {
      label: string; description?: string; detail: string; chatId: string; childId?: string;
    }[] = cards.map((card) => ({
      // Same title/state projection as the cards and banner.
      label: card.title,
      description: `${PRIMARY_STATE_LABELS[card.primary]}${card.unread ? " · new activity" : ""}`,
      detail: `${card.agentDisplayName} — ${card.directoryFull}`,
      chatId: card.chatId,
    }));
    // Known children as additive items — label = child
    // title, detail = "{root} › {ancestors}" context, target = the child.
    // The Quick Pick reads the current snapshot synchronously (no async
    // loading); zero children = the unchanged root list.
    if (options.subagents) for (const card of cards) {
      for (const row of card.children ?? []) {
        // Group rows are disclosure headers, not selectable children. A
        // label-less inactive row stays findable — it just
        // carries no state description.
        if (row.idleGroup !== undefined) continue;
        items.push({
          label: row.title,
          ...(row.stateLabel !== undefined ? { description: row.stateLabel } : {}),
          detail: [card.title, ...row.ancestorTitles].join(" › "),
          chatId: card.chatId,
          childId: row.childId,
        });
      }
    }
    return vscode.window.showQuickPick(items, {
      placeHolder,
      matchOnDescription: true,
      matchOnDetail: true,
    });
  }

  const commands: PanelCommands = {
    connectToAgent() {
      showWelcome();
    },
    async newConversation() {
      // The unified launcher replaces the palette
      // fast-start — one behavior behind every New entry point, prefilled
      // from the current conversation, cancellable before registration.
      openLauncher();
    },
    async switchChat() {
      const picked = await pickChat(COMMAND_COPY["command.switchChat"].label, { subagents: true });
      // A child pick opens the child transcript (a stale
      // pick — child retired between listing and pick — fails the host
      // announced-child membership check and is inert).
      if (picked?.childId !== undefined) coordinator.activateChild(picked.chatId, picked.childId);
      else if (picked) focusChat(picked.chatId, "palette"); // Palette routes through the coordinator
    },
    async cancelCurrentTurn() {
      // The native command captures the live turn's identity at
      // action time and the aggregate revalidates it at the effect.
      const chat = deps.registry.focused()?.chat;
      if (!chat) return;
      const cancel = cancelLiveTurn(chat);
      if (!cancel.acted) return;
      await cancel.accepted;
    },
    async stopChat() {
      // Only a whole chat can be stopped.
      const picked = await pickChat(COMMAND_COPY["chat.stopAndClose"].label, { subagents: false });
      // The palette stop routes through the SAME host-owned
      // guard as the card action (closeChat → coordinator.requestClose) —
      // never a bypass around the §10.4 confirmation.
      if (picked) await closeChat(picked.chatId);
    },
    setAgentMode: () => setAgentOption("mode"),
    setAgentModel: () => setAgentOption("model"),
  };


  return { commands };
}
