// The context menu of a row of the chat list.

import type { ClientCommand } from "../wire/clientCommands.js";
import { anyUnread, cardActions, type CardActionId } from "../agentOverview/cardActions.js";
import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../presentation/commandCopy.js";
import type { MenuEntry, MenuHost, MenuPage } from "./chatMenu.js";
import type { TuiClient } from "./client.js";
import { createQuestions } from "./questions.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";
import type { GroupRowTarget } from "./views/groupRows.js";

/** What a row of the chat list stands for. */
export type ChatRowTarget = GroupRowTarget | { readonly kind: "own"; readonly chatId: string; readonly childId?: string };

type RowMenuHost = Pick<MenuHost, "close" | "waiting" | "nextInput" | "startChat"> & {
  /** What a left click on the row does. */
  open(): void;
  newChatIn(projectId: string): void;
};

export function chatRowMenu(client: TuiClient, theme: Theme, host: RowMenuHost, target: ChatRowTarget): MenuPage {
  const open = (label: string): MenuEntry => ({ id: "open", label, run: host.open });
  if (target.kind === "group") {
    return { title: "Project", entries: () => [{ id: "new", label: withEllipsis(COMMAND_COPY["chat.new"].surfaces.terminal), keywords: "conversation", run: () => host.newChatIn(target.projectId) }, open("Fold or unfold")] };
  }
  if (target.kind === "other") {
    return { title: "Chat of another project", note: () => "Go to its project to manage it.", entries: () => [open("Go to this chat")] };
  }
  const { chatId, childId } = target;
  const card = () => client.cards().find(entry => entry.chatId === chatId);
  if (childId !== undefined) {
    const child = () => card()?.children?.find(entry => entry.childId === childId);
    return {
      title: cleanLine(child()?.title ?? "Subagent"), empty: SHARED_TERMS.emptyStates.panelEmpty.subagentGone,
      entries: () => { const row = child(); return row === undefined ? [] : [open(row.idleGroup === undefined ? "Open this subagent" : "Fold or unfold")]; },
    };
  }

  const { askTitle } = createQuestions(theme, host.close);
  const send = (message: ClientCommand) => ({ run: () => { client.projectCommand(message); } });
  const does: Readonly<Record<CardActionId, () => Pick<MenuEntry, "run" | "ask">>> = {
    rename: () => ({ ask: () => askTitle(card()?.title ?? "", title => { client.projectCommand({ command: "overview/rename", chatId, title }); }) }),
    "mark-unread": () => send({ command: "overview/mark-unread", chatId }),
    pin: () => send({ command: "overview/pin", chatId, pinned: card()?.pinned !== true }),
    "cancel-turn": () => send({ command: "overview/cancel-turn", chatId }),
    "restart-request": () => send({ command: "overview/restart-request", chatId }),
    "stop-and-close": () => send({ command: "overview/close-request", chatId }),
    "new-with-agent": () => ({ run: () => { const agent = card()?.agentKey; if (agent !== undefined) host.startChat(agent); } }),
    "next-input": () => ({ run: host.nextInput }),
  };
  return {
    title: cleanLine(card()?.title ?? SHARED_TERMS.panels.chat), empty: SHARED_TERMS.emptyStates.panelEmpty.chatClosed,
    entries: () => {
      const shown = card();
      if (shown === undefined) return [];
      return [
        ...cardActions(shown)
          .filter(({ id }) => id !== "next-input" || host.waiting() > 0)
          .map(({ id, label }) => ({ id, label, ...(id === "cancel-turn" ? {} : { keywords: "conversation" }), ...does[id]() })),
        ...(anyUnread(client.cards()) ? [{ id: "mark-all-read", label: COMMAND_COPY["chat.markAllRead"].label, run: client.markAllRead }] : []),
      ];
    },
  };
}
