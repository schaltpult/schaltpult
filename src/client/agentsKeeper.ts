// Keeps the Agents pane of one project as the user left it. The server lists
// saved sessions per connection, so a new one starts with every agent folded:
// this expands the same agents again and shows their last rows until then.

import type { ClientCommand } from "../wire/clientCommands.js";
import { LOADING_MORE_LABEL, type AgentsRowView, type AgentsSnapshot } from "../agentsView/contract.js";

/** An agent row with the rows below it. */
type Block = { readonly agent: AgentsRowView; readonly below: readonly AgentsRowView[] };

type Pending = Block & {
  asked: boolean;
  /** How many sessions were there when the next page was asked for. */
  pagedAt: number;
  /** The server showed that it loads that page. */
  paging: boolean;
  /** Pages in a row that added no session. */
  emptyPages: number;
  /** The server had it expanded; folded after that, it stays folded. */
  expanded: boolean;
  /** What the user chose in the kept rows; the server takes it once it lists them. */
  readonly held: ClientCommand[];
};

export type AgentsKeeper = {
  /** What to show; the same object until something changes. */
  view(): AgentsSnapshot | undefined;
  /** The connection is new: nothing is expanded there. */
  reset(): void;
  receive(snapshot: AgentsSnapshot): void;
  /** The connection takes commands now. */
  ready(): void;
  /** False: the server does not have this row now. The command is done, or is
   * sent once it has. */
  passes(message: ClientCommand): boolean;
};

function blocksOf(rows: readonly AgentsRowView[]): Block[] {
  const blocks: { agent: AgentsRowView; below: AgentsRowView[] }[] = [];
  for (const row of rows) {
    if (row.type === "agent") blocks.push({ agent: row, below: [] });
    else blocks[blocks.length - 1]?.below.push(row);
  }
  return blocks;
}

const loading = ({ agent, below }: Block): boolean =>
  agent.spinner === true || below.length === 0 || below.some(row => row.hintGlyph === "spinner");

/** Then the kept rows go, though the server says there is more. */
const MAX_EMPTY_PAGES = 3;

const sessions = ({ below }: Block): number => below.filter(row => row.type === "session").length;

export type AgentsKeeperCtx = {
  readonly known?: AgentsSnapshot;
  /** Whether the connection takes commands now. */
  isReady(): boolean;
  send(message: ClientCommand): void;
};

export function createAgentsKeeper(ctx: AgentsKeeperCtx): AgentsKeeper {
  const pending = new Map<string, Pending>();
  let received: AgentsSnapshot | undefined;
  /** A view counts from one, whatever connection its rows came from. */
  let rev = 1;
  let shown: AgentsSnapshot | undefined = ctx.known === undefined ? undefined : { ...ctx.known, rev };

  function reset(): void {
    received = undefined;
    pending.clear();
    for (const block of blocksOf(shown?.rows ?? [])) {
      const { agentName, expanded } = block.agent;
      if (expanded === true && agentName !== undefined) pending.set(agentName, { ...block, asked: false, pagedAt: 0, paging: false, emptyPages: 0, expanded: false, held: [] });
    }
  }
  reset();

  function show(): void {
    if (received === undefined) return;
    // Rows from before the connection has the project are not the project's.
    if (pending.size > 0 && !ctx.isReady()) return;
    const rows = pending.size === 0 ? received.rows : blocksOf(received.rows).flatMap(({ agent, below }) => {
      const kept = agent.agentName === undefined ? undefined : pending.get(agent.agentName);
      return kept === undefined ? [agent, ...below] : [{ ...agent, expanded: true }, ...kept.below];
    });
    shown = { ...received, rows, rev: ++rev };
  }

  function restore(): void {
    if (received === undefined || pending.size === 0 || !ctx.isReady()) return;
    const blocks = new Map(blocksOf(received.rows).map(block => [block.agent.agentName, block]));
    for (const [agentName, kept] of pending) {
      const block = blocks.get(agentName);
      // Not shown either; it may come with the next rows.
      if (block === undefined) continue;
      if (block.agent.expanded === true) {
        kept.expanded = true;
        if (loading(block)) continue;
        // The user had loaded more pages than the first.
        const listed = sessions(block);
        const next = block.below.find(row => row.type === "load-more");
        if (next?.label === LOADING_MORE_LABEL) {
          kept.paging = true;
          continue;
        }
        if (kept.pagedAt < listed) kept.emptyPages = 0;
        // Between the request and its start the rows can come as they were.
        else if (kept.paging) kept.emptyPages += 1;
        const failed = next?.status?.tone === "error" || block.below.some(row => row.commandHint === "schaltpult.refreshSessions");
        if (sessions(kept) <= listed || next === undefined || failed || kept.emptyPages >= MAX_EMPTY_PAGES) {
          pending.delete(agentName);
          for (const message of kept.held) ctx.send(message);
        }
        else if (kept.pagedAt < listed || kept.paging) {
          kept.pagedAt = listed;
          kept.paging = false;
          ctx.send({ command: "agents/load-more", agentName });
        }
      } else if (kept.expanded) pending.delete(agentName);
      else if (!kept.asked) {
        kept.asked = true;
        ctx.send({ command: "agents/toggle-expand", agentName });
      }
    }
  }

  return {
    view: () => shown,
    reset,
    receive(snapshot) {
      received = snapshot;
      restore();
      show();
    },
    ready() {
      if (received === undefined) return;
      restore();
      show();
    },
    passes(message) {
      const { command } = message;
      const agentName = "agentName" in message ? message.agentName : undefined;
      const kept = typeof agentName !== "string" || !command.startsWith("agents/") ? undefined : pending.get(agentName);
      if (kept === undefined || typeof agentName !== "string") return true;
      if (command !== "agents/toggle-expand") {
        kept.held.push(message);
        return false;
      }
      pending.delete(agentName);
      show();
      return kept.asked;
    },
  };
}
