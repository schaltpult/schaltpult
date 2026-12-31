// The Agents pane over all projects. The open one is listed by the main
// connection. For the other projects: their agents and saved sessions, each
// over a connection of its own, because a connection belongs to one project. The
// connection exists while its group is expanded, and what it lists ends with it.

import type { ClientCommand } from "../wire/clientCommands.js";
import { AGENTS_BROWSE_FEATURE, type AgentsBrowseFrame, type AgentsSnapshot } from "../agentsView/contract.js";
import { compareGroups, type ProjectGroup } from "../agentOverview/projectFeed.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";
import { disambiguateDirectories } from "../agentOverview/projection.js";
import { createAgentsKeeper, type AgentsKeeper } from "./agentsKeeper.js";
import { decodeFrame } from "./frameDecoder.js";
import { SOCKET_OPEN, type ClientHttp, type ClientSocket, type ClientTimers, type OpenClientSocket } from "./ports.js";
import { AUTH_CLOSE_CODE, backoffDelay } from "./reconnect.js";
import type { SwitchTarget } from "./switchTarget.js";

/** These sockets start at reconnect's second step: 500 → 1000 → 2000 → 4000 ms. */
const RETRY_STEP_OFFSET = 1;

const REFUSALS: Readonly<Record<string, string>> = {
  "unknown-project": "This project was removed from the list.",
  "project-missing": "The directory of this project no longer exists.",
};

export type AgentProject = {
  readonly projectId: string;
  readonly name: string;
  readonly directory: string;
  /** Set when another project has the same name. */
  readonly directoryHint?: string;
  readonly expanded: boolean;
  /** Undefined until the server answered. */
  readonly snapshot?: AgentsSnapshot;
  /** Why there is no snapshot, or why it is not current. */
  readonly problem?: string;
};

export type AgentProjects = {
  /** The other saved projects, by name. Empty: the pane needs no groups. */
  list(): readonly AgentProject[];
  /** The pane of the open project. */
  own(): OwnAgents;
  foldOwn(): void;
  receiveOwn(snapshot: AgentsSnapshot): void;
  /** The main connection takes commands of the open project now. */
  ownReady(): void;
  /** Ask before sending a command of the own pane. False: nothing to send. */
  passesOwn(message: ClientCommand): boolean;
  /** All saved projects, the open one too. */
  saved(): readonly SavedProject[];
  /** Read the saved projects again. */
  refresh(): void;
  /** The main connection is authorized. */
  connected(features: readonly string[]): void;
  disconnected(): void;
  /** These projects have chats: read the saved projects again when one is new. */
  noteProjects(projectIds: readonly string[]): void;
  setExpanded(projectId: string, expanded: boolean): void;
  /** False: this project has no live connection. */
  send(projectId: string, message: ClientCommand): boolean;
  dispose(): void;
};

type OwnAgents = {
  readonly unfolded: boolean;
  /** How many of the other projects come before it. */
  readonly index: number;
  readonly snapshot?: AgentsSnapshot;
};

/** What outlives a client: the next one, for another project, starts with it. */
export type AgentsMemory = {
  /** The chats of all projects, for the hosts that hand them over here. */
  groups?: readonly ProjectGroup[];
  saved: readonly SavedProject[];
  /** What the user filters the pane by. */
  query?: string;
  /** The same for the Chats pane. */
  chatsQuery?: string;
  /** How tall the pane was before that, where a host keeps it so. */
  queryHeight?: number;
  /** By project; without an entry it was never unfolded. */
  readonly places: Map<string, { unfolded: boolean; snapshot?: AgentsSnapshot }>;
};

export const createAgentsMemory = (): AgentsMemory => ({ saved: [], places: new Map() });

type SavedProject = { readonly projectId: string; readonly name: string; readonly directory: string };
type Side = {
  socket?: ClientSocket;
  /** The frames of the pane count from here on. */
  bound: boolean;
  readonly keeper: AgentsKeeper;
  problem?: string;
  attempt: number;
  retry?: unknown;
};

/** Agent definitions are managed in the open project. */
const withoutManaging = (snapshot: AgentsSnapshot): AgentsSnapshot =>
  ({ ...snapshot, permittedActions: snapshot.permittedActions?.filter(action => action !== "add" && action !== "edit" && action !== "remove") ?? [] });

export type AgentProjectsCtx = {
  readonly http: ClientHttp;
  readonly timers: ClientTimers;
  readonly openSocket: OpenClientSocket;
  openProjectId(): string | undefined;
  changed(): void;
  /** A session of another project is a chat there now. */
  opened(target: SwitchTarget): void;
  /** Whether the main connection takes commands of the open project. */
  isOwnReady(): boolean;
  sendOwn(message: ClientCommand): void;
  readonly memory: AgentsMemory;
};

export function createAgentProjects(ctx: AgentProjectsCtx): AgentProjects {
  const { memory } = ctx;
  let live = false;
  let disposed = false;
  let reading = 0;
  /** Asked for once each: a project without its directory is never listed. */
  const noted = new Set<string>();
  const sides = new Map<string, Side>();
  const start = ctx.openProjectId();
  // Whoever goes to a project wants to see its agents.
  let ownUnfolded = true;
  const ownKnown = start === undefined ? undefined : memory.places.get(start)?.snapshot;
  const own = createAgentsKeeper({
    ...(ownKnown === undefined ? {} : { known: ownKnown }),
    isReady: ctx.isOwnReady,
    send: ctx.sendOwn,
  });
  for (const [projectId, { unfolded }] of memory.places) if (unfolded && projectId !== start) sides.set(projectId, createSide(projectId));

  function createSide(projectId: string): Side {
    const known = memory.places.get(projectId)?.snapshot;
    const side: Side = {
      bound: false, attempt: 0,
      keeper: createAgentsKeeper({
        ...(known === undefined ? {} : { known: withoutManaging(known) }),
        isReady: () => side.bound,
        send: message => { post(projectId, side, message); },
      }),
    };
    return side;
  }

  function post(projectId: string, side: Side, message: ClientCommand): boolean {
    if (side.socket === undefined || !side.bound || side.socket.readyState !== SOCKET_OPEN) return false;
    side.socket.send(JSON.stringify({ ...message, projectId }));
    return true;
  }

  function rememberOwn(): void {
    const projectId = ctx.openProjectId();
    if (projectId !== undefined) remember(projectId, ownUnfolded, own);
  }

  function remember(projectId: string, unfolded: boolean, keeper?: AgentsKeeper): void {
    const snapshot = keeper?.view() ?? memory.places.get(projectId)?.snapshot;
    memory.places.set(projectId, { unfolded, ...(snapshot === undefined ? {} : { snapshot }) });
  }

  function close(side: Side): void {
    const { socket } = side;
    side.socket = undefined;
    side.bound = false;
    if (side.retry !== undefined) ctx.timers.cancel(side.retry);
    side.retry = undefined;
    socket?.close();
  }

  function connect(projectId: string, side: Side): void {
    close(side);
    side.keeper.reset();
    const mine = (): boolean => !disposed && side.socket === socket && sides.get(projectId) === side;
    const socket: ClientSocket = ctx.openSocket({
      message: data => { if (mine()) receive(projectId, side, socket, data); },
      close: code => {
        if (!mine()) return;
        side.socket = undefined;
        side.bound = false;
        // Signed out, or the main connection is gone too: that one decides.
        if (code === AUTH_CLOSE_CODE || !live) return;
        side.problem = "Reconnecting…";
        const delay = backoffDelay(side.attempt + RETRY_STEP_OFFSET);
        side.attempt += 1;
        side.retry = ctx.timers.schedule(delay, () => connect(projectId, side));
        ctx.changed();
      },
    });
    side.socket = socket;
  }

  /** The socket's first `session/status` handshake; consumed before the frame
   * switch, it asks for this project's listing once authorized. */
  function receiveSessionStatus(projectId: string, socket: ClientSocket, raw: unknown): boolean {
    if (fieldsOf(raw).type !== "session/status") return false;
    if (fieldsOf(raw).status === "authorized") {
      socket.send(JSON.stringify({ command: "agents/browse", browse: projectId }));
    }
    return true;
  }

  function receive(projectId: string, side: Side, socket: ClientSocket, data: string): void {
    let raw: unknown;
    try { raw = JSON.parse(data); } catch { return; }
    if (receiveSessionStatus(projectId, socket, raw)) return;
    const decoded = decodeFrame(raw);
    if (decoded.kind === "ignored") return;
    const frame = decoded.frame as unknown as AgentsBrowseFrame | { t: "agents"; snapshot: AgentsSnapshot };
    switch (frame.t) {
      case "agents/browsing": side.bound = true; return;
      case "agents/browse-refused":
        side.problem = REFUSALS[frame.reason] ?? `The project could not be read (${frame.reason}).`;
        close(side);
        break;
      case "agents/opened":
        ctx.opened({ projectId, chatId: frame.chatId });
        return;
      case "agents":
        // Before the project is bound this is the list without any project.
        if (!side.bound) return;
        side.attempt = 0;
        side.problem = undefined;
        side.keeper.receive(withoutManaging(frame.snapshot));
        remember(projectId, true, side.keeper);
        break;
      default: return;
    }
    ctx.changed();
  }

  function refresh(): void {
    if (!live) return;
    const mine = ++reading;
    void ctx.http("/api/projects").then(async response => {
      if (!response.ok) return;
      const listed = fieldsOf(await response.json()).projects;
      if (disposed || mine !== reading || !Array.isArray(listed)) return;
      memory.saved = listed.flatMap((entry: unknown): SavedProject[] =>
        isPlainObject(entry) && typeof entry.id === "string" && typeof entry.canonicalDir === "string" && entry.directory === "available"
          ? [{ projectId: entry.id, directory: entry.canonicalDir, name: typeof entry.displayName === "string" ? entry.displayName : entry.canonicalDir }]
          : []).sort(compareGroups);
      for (const [projectId, side] of sides) {
        if (memory.saved.some(project => project.projectId === projectId)) continue;
        close(side);
        sides.delete(projectId);
        memory.places.delete(projectId);
      }
      ctx.changed();
    }).catch(() => { /* the last list stays */ });
  }

  return {
    own() {
      const snapshot = own.view();
      return {
        unfolded: ownUnfolded,
        index: Math.max(0, memory.saved.findIndex(project => project.projectId === ctx.openProjectId())),
        ...(snapshot === undefined ? {} : { snapshot }),
      };
    },
    foldOwn() {
      ownUnfolded = !ownUnfolded;
      rememberOwn();
      ctx.changed();
    },
    receiveOwn(snapshot) {
      own.receive(snapshot);
      rememberOwn();
      ctx.changed();
    },
    ownReady() {
      own.ready();
      rememberOwn();
      ctx.changed();
    },
    passesOwn(message) {
      const passes = own.passes(message);
      if (!passes) { rememberOwn(); ctx.changed(); }
      return passes;
    },
    saved: () => memory.saved,
    refresh,
    list() {
      const open = ctx.openProjectId();
      if (open === undefined) return [];
      const hints = disambiguateDirectories(memory.saved.map(project => project.directory));
      return memory.saved.flatMap((project, index): AgentProject[] => {
        if (project.projectId === open) return [];
        const side = sides.get(project.projectId);
        const snapshot = side?.keeper.view();
        const twin = memory.saved.some(other => other !== project && other.name.toLowerCase() === project.name.toLowerCase());
        return [{
          ...project,
          ...(twin ? { directoryHint: hints[index]! } : {}),
          expanded: side !== undefined,
          ...(snapshot === undefined ? {} : { snapshot }),
          ...(side?.problem === undefined ? {} : { problem: side.problem }),
        }];
      });
    },
    connected(features) {
      own.reset();
      live = features.includes(AGENTS_BROWSE_FEATURE);
      if (!live) { memory.saved = []; memory.places.clear(); for (const side of sides.values()) close(side); sides.clear(); ctx.changed(); return; }
      for (const [projectId, side] of sides) { side.attempt = 0; connect(projectId, side); }
      refresh();
    },
    disconnected() {
      live = false;
      for (const side of sides.values()) { close(side); side.problem = "Not connected."; }
      if (sides.size > 0) ctx.changed();
    },
    noteProjects(projectIds) {
      const fresh = projectIds.filter(id => !noted.has(id) && !memory.saved.some(project => project.projectId === id));
      if (!live || fresh.length === 0) return;
      for (const id of fresh) noted.add(id);
      refresh();
    },
    setExpanded(projectId, expanded) {
      const side = sides.get(projectId);
      if (expanded === (side !== undefined)) return;
      if (side !== undefined) {
        remember(projectId, false, side.keeper);
        close(side);
        sides.delete(projectId);
      } else if (memory.saved.some(project => project.projectId === projectId)) {
        const next = createSide(projectId);
        if (!live) next.problem = "Not connected.";
        remember(projectId, true, next.keeper);
        sides.set(projectId, next);
        if (live) connect(projectId, next);
      }
      ctx.changed();
    },
    send(projectId, message) {
      const side = sides.get(projectId);
      if (side === undefined) return false;
      if (side.keeper.passes(message)) return post(projectId, side, message);
      remember(projectId, true, side.keeper);
      ctx.changed();
      return true;
    },
    dispose() {
      disposed = true;
      for (const side of sides.values()) close(side);
      sides.clear();
    },
  };
}
