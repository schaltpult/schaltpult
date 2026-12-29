// The panel's agent-management wiring out of createPanel: the shared
// management controller's host ports (form view pushes, epoch guards, chat
// teardown before write) and the add-agent form entry point. The navigation
// epoch is read live through the panel host; the visibility check stays the
// panel's own.

import type { PanelHost } from "./panelTypes.js";
import type { OverviewCoordinator } from "../agentOverview/coordinator.js";
import type { PanelNoticePort } from "./panelNotices.js";
import { createAgentManagementController } from "./agentManagementController.js";
import { entryFor } from "../discovery/catalog.js";

type PanelAgentManagementCtx = Pick<
  PanelHost,
  "deps" | "flow" | "ui" | "focusedChatId" | "focusChat" | "showWelcome" | "refreshWelcome" | "post" | "applyFlow"
> & {
  readonly notices: PanelNoticePort;
  readonly coordinator: OverviewCoordinator;
  panelVisible(): boolean;
  /** The panel's one way to close chats; reports those that did not stop. */
  retireChats(chatIds: readonly string[]): Promise<{ failed: string[] }>;
};

export function createPanelAgentManagement(ctx: PanelAgentManagementCtx) {
  const {
    deps, notices, coordinator, panelVisible, applyFlow, post, ui, focusedChatId, retireChats, focusChat, showWelcome, refreshWelcome,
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
      catalogEntry: (name) => entryFor(deps.catalog(), name),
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
        const survivor = coordinator.survivorFor(chatIds, shownChatId);
        const { failed } = await retireChats(chatIds);
        return { closedIds: chatIds, failedIds: failed, shownChatId, survivor };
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
        return ctx.flow().epoch;
      },
      currentEpoch: () => ctx.flow().epoch,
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
