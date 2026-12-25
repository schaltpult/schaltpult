// The panel's agent-management wiring out of createPanel: the shared
// management controller's host ports (form view pushes, epoch guards, chat
// teardown before write) and the add-agent form entry point. The navigation
// epoch is read live through getFlow; the panel visibility check stays the
// panel's own.

import type { PanelDeps } from "./panelTypes.js";
import type { OverviewCoordinator } from "../agentOverview/coordinator.js";
import type { ChatDisplayStore, FlowTransition, PanelFlowState } from "../wire/panelState.js";
import type { ChatOpRouter } from "../chat/chatRegistry.js";
import type { PanelNoticePort } from "./panelNotices.js";
import type { HostMessage } from "../wire/protocol.js";
import type { PanelViewName } from "../wire/intentValidator.js";
import { createAgentManagementController } from "../webview/agentManagementController.js";

export type PanelAgentManagementCtx = {
  readonly deps: PanelDeps;
  readonly coordinator: OverviewCoordinator;
  readonly display: ChatDisplayStore;
  readonly opRouter: ChatOpRouter;
  readonly panelInitiatedClose: Set<string>;
  readonly notices: PanelNoticePort;
  /** The live flow (createPanel reassigns it on every transition). */
  getFlow(): PanelFlowState;
  panelVisible(): boolean;
  applyFlow(transition: FlowTransition, expectEpoch?: number): boolean;
  post(frame: HostMessage): void;
  ui(): { view: PanelViewName; chatId: string };
  focusedChatId(): string;
  focusChat(chatId: string): void;
  showWelcome(): void;
  refreshWelcome(): void;
};

export function createPanelAgentManagement(ctx: PanelAgentManagementCtx) {
  const {
    deps, coordinator, display, opRouter, panelInitiatedClose, notices,
    getFlow, panelVisible, applyFlow, post, ui, focusedChatId, focusChat, showWelcome, refreshWelcome,
  } = ctx;

  // --- Agent management workflow: the focused
  // controller owns pending form/entered values/save-in-progress/removal
  // confirmation; this panel owns visible transitions and delivery. ---

  const mgmt = createAgentManagementController(
    {
      saveAgentLiteral: deps.saveAgentLiteral,
      removeAgent: deps.removeAgent,
    },
    {
      catalogEntry: (name) => deps.catalog().find((e) => e.name === name),
      catalogHasName: (name) => deps.catalog().some((e) => e.name === name),
      liveChatsOf: (agentName) =>
        deps.registry.all().filter((e) => e.agentName === agentName).length,
      /** Teardown-before-write. */
      teardownAgentChats: async (agentName) => {
        const chatIds = deps.registry
          .all()
          .filter((e) => e.agentName === agentName)
          .map((e) => e.chatId);
        const shownChatId = focusedChatId();
        // §7.4: the nearest chat that is not being closed (next then previous).
        const closing = new Set(chatIds);
        const live = deps.registry.all();
        const shownAt = live.findIndex((entry) => entry.chatId === shownChatId);
        let survivor: string | undefined;
        if (shownAt >= 0) {
          const next = live.slice(shownAt + 1).find((entry) => !closing.has(entry.chatId));
          const previous = live.slice(0, shownAt).reverse().find((entry) => !closing.has(entry.chatId));
          survivor = next?.chatId ?? previous?.chatId;
        }
        for (const chatId of chatIds) {
          // Close BEFORE clearing identity (doClose ordering) — the
          // aggregate's closed/idle events must still reach onChatState so the
          // schaltpult.turnInProgress context key resets instead of sticking true.
          const wasFocused = chatId === focusedChatId();
          coordinator.retire(chatId);
          display.setAttachments(chatId, []); // Drafts die with the chat
          opRouter.forget(chatId);
          coordinator.settleCloseConfirmation(chatId);
          panelInitiatedClose.add(chatId); // This flow owns the transition
          try {
            await deps.registry.close(chatId); // standard teardown, exactly once
          } finally {
            panelInitiatedClose.delete(chatId);
          }
          if (wasFocused) {
            // The registry cleared focus on close — the derived owner
            // facts follow for free; only the context key needs a reset.
            deps.setTurnInProgress(false);
          }
        }
        return { closedIds: chatIds, shownChatId, survivor };
      },
      confirm: (message, confirmLabel) => deps.confirm.confirm(message, confirmLabel),
      panelVisible,
      event: (name) => deps.telemetry?.event(name),
      info: notices.notify,
    },
    {
      openFormView: (prefill, exactArgs, editing) => {
        applyFlow({ t: "add-form" });
        post(
          prefill !== undefined
            ? {
                t: "view",
                view: "add-form",
                prefill,
                ...(exactArgs !== undefined ? { prefillArgs: exactArgs } : {}),
                ...(editing !== undefined ? { editing } : {}),
              }
            : { t: "view", view: "add-form" },
        );
      },
      repushFormErrors: (values, errors) => {
        applyFlow({ t: "add-form" });
        const editing = mgmt.editingName();
        post({
          t: "view",
          view: "add-form",
          literalValues: values,
          errors,
          ...(editing !== undefined ? { editing } : {}),
        });
      },
      repushOverrideConfirm: (values) => {
        applyFlow({ t: "add-form" });
        const editing = mgmt.editingName();
        post({
          t: "view",
          view: "add-form",
          literalValues: values,
          overrideConfirm: { name: values.name.trim() },
          ...(editing !== undefined ? { editing } : {}),
        });
      },
      beginTransitioning: () => {
        applyFlow({ t: "transitioning" });
        return getFlow().epoch;
      },
      currentEpoch: () => getFlow().epoch,
      repushWriteError: (values, error) => {
        applyFlow({ t: "add-form" });
        const editing = mgmt.editingName();
        post({
          t: "view",
          view: "add-form",
          literalValues: values,
          errors: { command: error },
          ...(editing !== undefined ? { editing } : {}),
        });
      },
      showWelcome,
      refreshWelcome,
      afterRemoval: (closedIds, _shownChatId, survivor) => {
        const current = ui();
        const closedView =
          (current.view === "show-chat" || current.view === "show-child") &&
          closedIds.includes(current.chatId);
        if (closedView) {
          if (survivor !== undefined && deps.registry.get(survivor)) focusChat(survivor);
          else showWelcome();
        } else if (current.view === "welcome") {
          refreshWelcome();
        }
      },
      notify: notices.notify,
      log: deps.log,
    },
  );

  function showAddForm(): void {
    mgmt.openForm(undefined, undefined);
  }

  return { mgmt, showAddForm };
}
