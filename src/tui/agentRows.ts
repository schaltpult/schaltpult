// The project's agents and their saved sessions, as rows of the Agents pane
// and of the menu's "Saved sessions" page.

import { basename } from "node:path";
import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../presentation/commandCopy.js";
import type { AgentsIntent, AgentsRowConfirm, AgentsRowDeletion, AgentsRowView } from "../agentsView/contract.js";
import type { AgentProject } from "../client/agentProjects.js";
import type { Dialog, MenuEntry, MenuHost, MenuPage } from "./chatMenu.js";
import type { TuiClient } from "./client.js";
import { foldSign } from "./foldSign.js";
import { cleanLine, cleanText, literalText } from "./sanitize.js";
import type { Theme } from "./theme.js";
import { agentDefinitionPage } from "./agentDefinitions.js";
import { choice, createQuestions, words } from "./questions.js";

type RowHost = Pick<MenuHost, "close" | "copy" | "newChat" | "startChat">;

/** Where the rows of one project come from and where their commands go. */
type Source = { readonly projectId: string; send(message: AgentsIntent): void };

function historyRows(client: TuiClient, source: Source, theme: Theme, host: RowHost): (row: AgentsRowView) => MenuEntry {
  const { answer } = createQuestions(theme, host.close);

  /** Definitions are edited in the open project only. */
  function agentMenu(row: AgentsRowView, agentName: string): MenuPage {
    const definition = source.projectId === client.project.projectId ? agentDefinitionPage(client.agentDefinitions, theme, host, agentName) : undefined;
    if (definition !== undefined && client.agentDefinitions.facts() !== undefined) client.agentDefinitions.read();
    return {
      title: cleanLine(row.label),
      ...(definition === undefined ? { note: () => "Go to its project to edit or remove this agent." } : {}),
      entries: () => [{ id: "new", label: COMMAND_COPY["chat.newWithAgent"].label, keywords: "conversation", run: () => host.startChat(agentName, source.projectId) }, ...(definition?.entries() ?? [])],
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

  /** The second question replaces the first; "keep" is selected in both. */
  function deletionQuestions(row: AgentsRowView, deletion: AgentsRowDeletion, run: () => void): Dialog {
    let again = false;
    const second = confirmRow(row, deletion[1], run);
    const first = confirmRow(row, deletion[0], () => {});
    return () => {
      const model = again ? second() : first();
      if (again) return { ...model, key: `${model.key}:again` };
      return { ...model, rows: [...model.rows.slice(0, -1), choice(cleanLine(deletion[0].confirmLabel), () => { again = true; })] };
    };
  }

  function historyRow(row: AgentsRowView): MenuEntry {
    const { agentName, cwd, sessionId } = row;
    const post = (message: AgentsIntent) => () => source.send(message);
    const base = {
      id: row.id,
      label: `${row.level === 2 ? "  " : foldSign(row.expanded === true)}${cleanLine(row.label)}`,
      detail: `${row.level === 2 ? "    " : "  "}${cleanLine(row.status?.text ?? row.description ?? "")}`,
      level: row.level === 2 ? 2 : 1,
      ...(row.commandHint === "schaltpult.loadMoreSessions" ? { unlisted: true } : {}),
      ...(row.spinner === true ? { mark: theme.dim("loading") } : {}),
      stays: true,
    };
    if (agentName === undefined) return base;
    if (row.type === "agent") return { ...base, run: post({ command: "agents/toggle-expand", agentName }), menu: () => agentMenu(row, agentName) };
    if (row.type === "session") {
      if (cwd === undefined || sessionId === undefined) return base;
      const open = (): MenuPage => ({
        title: cleanLine(row.label), empty: "",
        entries: () => [
          ...(row.openable === false ? [] : [{ id: "open", label: "Open this session", run: post({ command: "agents/open-session", agentName, cwd, sessionId }) }]),
          { id: "copy", label: COMMAND_COPY["history.copySessionId"].label, run: () => host.copy(sessionId) },
          ...(row.confirm === undefined ? [] : [{ id: "forget", label: withEllipsis(cleanLine(row.confirm.confirmLabel)), ask: () => confirmRow(row, row.confirm!, post({ command: "agents/forget-session", agentName, cwd, sessionId })) }]),
          ...(row.deletion === undefined ? [] : [{ id: "delete", label: withEllipsis(COMMAND_COPY["agents.deleteSession"].label), ask: () => deletionQuestions(row, row.deletion!, post({ command: "agents/delete-session", agentName, cwd, sessionId })) }]),
        ],
      });
      return { ...base, stays: false, open, menu: open };
    }
    switch (row.commandHint) {
      case "schaltpult.loadMoreSessions": return { ...base, run: post({ command: "agents/load-more", agentName }) };
      case "schaltpult.refreshSessions": return { ...base, run: post({ command: "agents/retry", agentName }) };
      case "schaltpult.treeAuthenticate": return { ...base, run: post({ command: "agents/authenticate", agentName, ...(row.methodId === undefined ? {} : { methodId: row.methodId }) }) };
      case "schaltpult.grantAgentAccess": {
        const { confirm } = row;
        if (confirm === undefined) return base;
        return { ...base, stays: false, ask: () => confirmRow(row, confirm, post({ command: "agents/consent", agentName, ...(confirm.revision === undefined ? {} : { revision: confirm.revision }) })) };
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
  const own = withProject(projectId, rowsOf(client.history()?.rows ?? [], { projectId, send: message => { client.projectCommand(message); } }));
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
    { ...header(theme, { projectId, name, hint: COMMAND_COPY["projects.open"].label, unfolded, toggle: projects.foldOwn }), mark: theme.accent("open") },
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
    label: theme.bold(`${foldSign(unfolded)}${cleanLine(name)}`),
    detail: `  ${cleanLine(hint)}`,
    stays: true,
    run: toggle,
  };
}

function otherRows(client: TuiClient, theme: Theme, { projectId, snapshot, problem }: AgentProject, rowsOf: RowsOf): MenuEntry[] {
  const note = (text: string): MenuEntry[] => [{ id: `project-note:${projectId}`, level: 1, label: theme.dim(cleanLine(text)), stays: true }];
  if (problem !== undefined) return note(problem);
  if (snapshot === undefined) return note("Loading…");
  if (snapshot.rows.length === 0) return note(SHARED_TERMS.emptyStates.noAgents);
  return withProject(projectId, rowsOf(snapshot.rows, { projectId, send: message => { client.agentProjects.send(projectId, message); } }));
}

/** Every agent with everything that can be done with its sessions. */
export function historyPage(client: TuiClient, theme: Theme, host: RowHost): MenuPage {
  return {
    title: COMMAND_COPY["panel.savedSessions"].title,
    empty: () => client.history() === undefined ? "Loading…" : SHARED_TERMS.emptyStates.noAgentsInProject,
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
        return [row.openable === false || agentName === undefined || cwd === undefined || sessionId === undefined
          ? { ...line, stays: true, mark: theme.dim("not openable") }
          : { ...line, run: () => source.send({ command: "agents/open-session", agentName, cwd, sessionId }) }];
      }
      const { agentName } = row;
      if (row.type !== "agent" || row.expanded !== true || agentName === undefined) return [line];
      return [line, { id: `new:${agentName}`, label: `  ${COMMAND_COPY["chat.new"].label}`, level: 2, run: () => host.startChat(agentName, source.projectId) }];
    });
  }).map(({ detail: _detail, ...entry }) => entry);
}
