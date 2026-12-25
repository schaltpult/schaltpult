// The project's agents and their saved sessions, as rows of the Agents pane
// and of the menu's "Saved sessions" page.

import { basename } from "node:path";
import type { AgentsRowConfirm, AgentsRowView } from "../agentsView/contract.js";
import type { AgentProject } from "../client/agentProjects.js";
import type { Dialog, MenuEntry, MenuHost, MenuPage } from "./chatMenu.js";
import type { TuiClient } from "./client.js";
import { cleanLine, cleanText, literalText } from "./sanitize.js";
import type { Theme } from "./theme.js";
import { agentDefinitionPage } from "./agentDefinitions.js";
import { createQuestions, words } from "./questions.js";

type RowHost = Pick<MenuHost, "close" | "copy" | "newChat" | "startChat">;

/** Where the rows of one project come from and where their commands go. */
type Source = { readonly projectId: string; send(command: string, extra?: Readonly<Record<string, unknown>>): void };

function historyRows(client: TuiClient, source: Source, theme: Theme, host: RowHost): (row: AgentsRowView) => MenuEntry {
  const { answer } = createQuestions(theme, host.close);

  /** Definitions are edited in the open project only. */
  function agentMenu(row: AgentsRowView, agentName: string): MenuPage {
    const definition = source.projectId === client.project.projectId ? agentDefinitionPage(client.agentDefinitions, theme, host, agentName) : undefined;
    if (definition !== undefined && client.agentDefinitions.facts() !== undefined) client.agentDefinitions.read();
    return {
      title: cleanLine(row.label),
      ...(definition === undefined ? { note: () => "Go to its project to edit or remove this agent." } : {}),
      entries: () => [{ id: "new", label: "New chat with this agent", run: () => host.startChat(agentName, source.projectId) }, ...(definition?.entries() ?? [])],
    };
  }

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
    const post = (name: string, extra: Readonly<Record<string, unknown>> = {}) => () => source.send(name, { agentName, ...extra });
    const base = {
      id: row.id,
      label: `${row.level === 2 ? "  " : row.expanded === true ? "- " : "+ "}${cleanLine(row.label)}`,
      detail: `${row.level === 2 ? "    " : "  "}${cleanLine(row.status?.text ?? row.description ?? "")}`,
      level: row.level === 2 ? 2 : 1,
      ...(row.commandHint === "schaltpult.loadMoreSessions" ? { unlisted: true } : {}),
      ...(row.spinner === true ? { mark: theme.dim("loading") } : {}),
      stays: true,
    };
    if (row.type === "agent") return { ...base, run: post("agents/toggle-expand"), ...(agentName === undefined ? {} : { menu: () => agentMenu(row, agentName) }) };
    if (row.type === "session") {
      const open = (): MenuPage => ({
        title: cleanLine(row.label), empty: "",
        entries: () => [
          ...(row.openable === false ? [] : [{ id: "open", label: "Open this session", run: post("agents/open-session", { cwd, sessionId }) }]),
          { id: "copy", label: "Copy the session id", run: () => host.copy(sessionId ?? "") },
          ...(row.confirm === undefined ? [] : [{ id: "forget", label: `${cleanLine(row.confirm.confirmLabel)}…`, ask: () => confirmRow(row, row.confirm!, post("agents/forget-session", { cwd, sessionId })) }]),
        ],
      });
      return { ...base, stays: false, open, menu: open };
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

type RowsOf = (rows: readonly AgentsRowView[], source: Source) => MenuEntry[];

/** Below its project's header, so that the next header stands out. */
const indented = (entries: readonly MenuEntry[]): MenuEntry[] =>
  entries.map(entry => ({ ...entry, label: `  ${entry.label}`, ...(entry.detail === undefined ? {} : { detail: `  ${entry.detail}` }) }));

/** A header per project with its rows when it is unfolded, by name: going to
 * another project moves nothing. With one project there are no headers. */
function byProject(client: TuiClient, theme: Theme, rowsOf: RowsOf): MenuEntry[] {
  const { projectId, canonicalDir } = client.project;
  const projects = client.agentProjects;
  const own = withProject(projectId, rowsOf(client.history()?.rows ?? [], { projectId, send: client.projectCommand }));
  const others = projects.list();
  if (others.length === 0) return own;
  const { unfolded, index } = projects.own();
  const groups = others.map(project => {
    const { name, directory, directoryHint, expanded } = project;
    return [
      header(theme, { projectId: project.projectId, name, hint: directoryHint ?? directory, unfolded: expanded, toggle: () => projects.setExpanded(project.projectId, !expanded) }),
      ...(expanded ? indented(otherRows(client, theme, project, rowsOf)) : []),
    ];
  });
  const name = projects.saved().find(project => project.projectId === projectId)?.name ?? basename(canonicalDir);
  groups.splice(index, 0, [
    { ...header(theme, { projectId, name, hint: "Open project", unfolded, toggle: projects.foldOwn }), mark: theme.accent("open") },
    ...(unfolded ? indented(own) : []),
  ]);
  return groups.flat();
}

/** Row ids are unique in one project only. */
const withProject = (projectId: string, entries: readonly MenuEntry[]): MenuEntry[] =>
  entries.map(entry => ({ ...entry, id: `${projectId}:${entry.id}` }));

function header(theme: Theme, { projectId, name, hint, unfolded, toggle }: { projectId: string; name: string; hint: string; unfolded: boolean; toggle(): void }): MenuEntry {
  return {
    id: `project:${projectId}`,
    level: 0,
    label: theme.bold(`${unfolded ? "▾" : "▸"} ${cleanLine(name)}`),
    detail: `  ${cleanLine(hint)}`,
    stays: true,
    run: toggle,
  };
}

function otherRows(client: TuiClient, theme: Theme, { projectId, snapshot, problem }: AgentProject, rowsOf: RowsOf): MenuEntry[] {
  const note = (text: string): MenuEntry[] => [{ id: `project-note:${projectId}`, level: 1, label: theme.dim(text), stays: true }];
  if (problem !== undefined) return note(problem);
  if (snapshot === undefined) return note("Loading…");
  if (snapshot.rows.length === 0) return note("No agents");
  return withProject(projectId, rowsOf(snapshot.rows, { projectId, send: (command, extra) => { client.agentProjects.send(projectId, command, extra); } }));
}

/** Every agent with everything that can be done with its sessions. */
export function historyPage(client: TuiClient, theme: Theme, host: RowHost): MenuPage {
  return {
    title: "Saved sessions by agent",
    empty: () => client.history() === undefined ? "Loading…" : "This project has no agents.",
    entries: () => byProject(client, theme, (rows, source) => rows.map(historyRows(client, source, theme, host))),
  };
}

/** One line per row; an open agent also offers a new chat, and choosing a
 * session opens it. The menu page has the rarer actions. */
export function agentPaneEntries(client: TuiClient, theme: Theme, host: RowHost): readonly MenuEntry[] {
  return byProject(client, theme, (rows, source) => {
    const entry = historyRows(client, source, theme, host);
    return rows.flatMap((row): MenuEntry[] => {
      const { detail: _detail, open: _open, ...base } = entry(row);
      const line: MenuEntry = { ...base, ...(row.status === undefined ? {} : { label: `${base.label}: ${cleanLine(row.status.text)}` }) };
      if (row.type === "session") {
        const { agentName, cwd, sessionId } = row;
        return [row.openable === false
          ? { ...line, stays: true, mark: theme.dim("not openable") }
          : { ...line, run: () => source.send("agents/open-session", { agentName, cwd, sessionId }) }];
      }
      const { agentName } = row;
      if (row.type !== "agent" || row.expanded !== true || agentName === undefined) return [line];
      return [line, { id: `new:${agentName}`, label: "  New chat…", level: 2, run: () => host.startChat(agentName, source.projectId) }];
    });
  }).map(({ detail: _detail, ...entry }) => entry);
}
