// The project's agents and their saved sessions, as rows of the Agents pane
// and of the menu's "Saved sessions" page.

import type { AgentsRowConfirm, AgentsRowView } from "../agentsView/contract.js";
import type { Dialog, MenuEntry, MenuHost, MenuPage } from "./chatMenu.js";
import type { TuiClient } from "./client.js";
import { cleanLine, cleanText, literalText } from "./sanitize.js";
import type { Theme } from "./theme.js";
import type { PromptRow } from "./views/promptPanel.js";

type RowHost = Pick<MenuHost, "close" | "copy">;

function historyRows(client: TuiClient, theme: Theme, host: RowHost): (row: AgentsRowView) => MenuEntry {
  const words = (value: string): PromptRow => ({ kind: "text", text: value });
  const answer = (label: string, run: () => void = () => {}): PromptRow => ({ kind: "choice", label, run: () => { host.close(); run(); } });

  function confirmRow(row: AgentsRowView, confirm: AgentsRowConfirm, run: () => void): Dialog {
    return () => ({
      key: `history:${row.id}`, title: cleanLine(confirm.prompt),
      rows: [
        ...confirm.facts.flatMap(fact => [words(theme.bold(cleanLine(fact.label))), words(literalText(fact.value))]),
        ...confirm.notes.map(note => words(cleanText(note))),
        answer(cleanLine(confirm.cancelLabel)), answer(cleanLine(confirm.confirmLabel), run),
      ],
    });
  }

  function historyRow(row: AgentsRowView): MenuEntry {
    const { agentName, cwd, sessionId } = row;
    const post = (name: string, extra: Readonly<Record<string, unknown>> = {}) => () => client.projectCommand(name, { agentName, ...extra });
    const base = {
      id: row.id,
      label: `${row.level === 2 ? "  " : row.expanded === true ? "- " : "+ "}${cleanLine(row.label)}`,
      detail: `${row.level === 2 ? "    " : "  "}${cleanLine(row.status?.text ?? row.description ?? "")}`,
      ...(row.spinner === true ? { mark: theme.dim("loading") } : {}),
      stays: true,
    };
    if (row.type === "agent") return { ...base, run: post("agents/toggle-expand") };
    if (row.type === "session") {
      return {
        ...base, stays: false,
        open: (): MenuPage => ({
          title: cleanLine(row.label), empty: "",
          entries: () => [
            ...(row.openable === false ? [] : [{ id: "open", label: "Open this session", run: post("agents/open-session", { cwd, sessionId }) }]),
            { id: "copy", label: "Copy the session id", run: () => host.copy(sessionId ?? "") },
            ...(row.confirm === undefined ? [] : [{ id: "forget", label: `${cleanLine(row.confirm.confirmLabel)}…`, ask: () => confirmRow(row, row.confirm!, post("agents/forget-session", { cwd, sessionId })) }]),
          ],
        }),
      };
    }
    switch (row.commandHint) {
      case "schaltpult.loadMoreSessions": return { ...base, run: post("agents/load-more") };
      case "schaltpult.refreshSessions": return { ...base, run: post("agents/retry") };
      case "schaltpult.treeAuthenticate": return { ...base, run: post("agents/authenticate", row.methodId === undefined ? {} : { methodId: row.methodId }) };
      case "schaltpult.grantAgentAccess": {
        const { confirm } = row;
        if (confirm === undefined) return base;
        return { ...base, stays: false, ask: () => confirmRow(row, confirm, post("agents/consent", confirm.revision === undefined ? {} : { revision: confirm.revision })) };
      }
      default: return base;
    }
  }

  return historyRow;
}

/** Every agent with everything that can be done with its sessions. */
export function historyPage(client: TuiClient, theme: Theme, host: RowHost): MenuPage {
  const entry = historyRows(client, theme, host);
  return {
    title: "Saved sessions by agent",
    empty: () => client.history() === undefined ? "Loading…" : "This project has no agents.",
    entries: () => (client.history()?.rows ?? []).map(entry),
  };
}

/** One line per row; an open agent also offers a new chat, and choosing a
 * session opens it. The menu page has the rarer actions. */
export function agentPaneEntries(client: TuiClient, theme: Theme, host: RowHost, startChat: (agentKey: string) => void): readonly MenuEntry[] {
  const entry = historyRows(client, theme, host);
  return (client.history()?.rows ?? []).flatMap((row): MenuEntry[] => {
    const { detail: _detail, open: _open, ...base } = entry(row);
    const line: MenuEntry = { ...base, ...(row.status === undefined ? {} : { label: `${base.label}: ${cleanLine(row.status.text)}` }) };
    if (row.type === "session") {
      const { agentName, cwd, sessionId } = row;
      return [row.openable === false
        ? { ...line, stays: true, mark: theme.dim("not openable") }
        : { ...line, run: () => client.projectCommand("agents/open-session", { agentName, cwd, sessionId }) }];
    }
    const { agentName } = row;
    if (row.type !== "agent" || row.expanded !== true || agentName === undefined) return [line];
    return [line, { id: `new:${agentName}`, label: "  New chat…", run: () => startChat(agentName) }];
  });
}
