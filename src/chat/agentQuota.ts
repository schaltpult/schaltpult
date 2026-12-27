// The usage limits of the agent's account on one chat's connection
// (`quota/status`, `quota/status_update`), and the one warning before a limit is
// reached. The snapshot lives on the connection generation, so a reconnect
// starts without one.

import { parseQuotaStatus, quotaView, type QuotaMeter } from "../connection/quotaStatus.js";
import { errorMessage } from "../util/errorMessage.js";
import type { QuotaView } from "../wire/protocol.js";
import { chatNow } from "./chatDebug.js";
import type { ChatAggregateDeps, GenerationOwner } from "./chatTypes.js";

/** The agents compute the reset time anew each time; it moves by seconds. */
const SAME_WINDOW_MS = 10 * 60_000;

export type AgentQuotaCtx = {
  chatId: string;
  deps: Pick<ChatAggregateDeps, "log" | "now">;
  current(): GenerationOwner | undefined;
  owns(owner: GenerationOwner): boolean;
  /** The conversation is open and can take a row. */
  open(): boolean;
  publishState(): void;
  warn(meter: Pick<QuotaMeter, "label" | "usedPercent">, reached: boolean): void;
  redact(text: string): string;
};

export type AgentQuota = {
  /** Ask for the limits: on a new connection, and again when its session is open,
   * because some agents can read them only through a session. */
  refresh(owner: GenerationOwner | undefined): void;
  /** `quota/status_update`. */
  updated(owner: GenerationOwner, raw: unknown): void;
  /** Undefined: never reported; null: nothing to show any more. */
  view(): QuotaView | null | undefined;
  /** The conversation has opened, or a turn begins. */
  warnIfClose(): void;
  /** The name of the limit a `-32003` error speaks of. */
  nameOf(limit: { poolId?: string; meterId?: string }): string | undefined;
};

export function createAgentQuota(ctx: AgentQuotaCtx): AgentQuota {
  const { deps, owns } = ctx;
  const tag = `[chat=${ctx.chatId}] agentQuota:`;
  let seen = false;
  /** Per meter the reset time of the window it was already warned about. */
  const warned = new Map<string, number | undefined>();

  const pools = () => ctx.current()?.quota?.pools ?? [];

  function warnIfClose(): void {
    if (!ctx.open()) return;
    const now = chatNow(deps);
    for (const pool of pools()) {
      if (pool.state === "unavailable") continue;
      for (const meter of pool.meters) {
        const { level, resetsAt } = meter;
        const key = JSON.stringify([pool.id, meter.id]);
        if (level === undefined) {
          warned.delete(key);
          continue;
        }
        if (resetsAt !== undefined && resetsAt <= now) continue;
        if (warned.has(key)) {
          const last = warned.get(key);
          if (last === undefined || resetsAt === undefined || resetsAt - last < SAME_WINDOW_MS) continue;
        }
        warned.set(key, resetsAt);
        ctx.warn(meter, level === "exceeded");
      }
    }
  }

  function apply(owner: GenerationOwner, raw: unknown): void {
    if (!owns(owner)) return;
    const next = parseQuotaStatus(raw);
    if (next === undefined) {
      deps.log.warn(`${tag} malformed usage limits ignored`);
      return;
    }
    const changed = JSON.stringify(owner.quota) !== JSON.stringify(next);
    owner.quota = next;
    if (!changed) return;
    ctx.publishState();
    warnIfClose();
  }

  return {
    refresh(owner) {
      if (owner?.capabilities?.quota !== true || owner.connection === undefined) return;
      owner.connection.peer.quotaStatus(owner.cancellation.signal).then(
        (status) => apply(owner, status),
        (error: unknown) => { if (owns(owner)) deps.log.debug(`${tag} quota/status failed: ${ctx.redact(errorMessage(error))}`); },
      );
    },
    updated(owner, raw) {
      if (owner.capabilities?.quota === true) apply(owner, raw);
    },
    view() {
      const view = quotaView(ctx.current()?.quota);
      if (view !== undefined) seen = true;
      return view ?? (seen ? null : undefined);
    },
    warnIfClose,
    nameOf({ poolId, meterId }) {
      const pool = pools().find(({ id }) => id === poolId);
      return pool?.meters.find(({ id }) => id === meterId)?.label ?? pool?.label;
    },
  };
}
