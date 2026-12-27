// The account's usage limits as the agent reports them (`quota/status`,
// `quota/status_update`): the guard over the untrusted payload and the one
// projection every client shows. Nothing is worked out that the agent did not
// say. Pure: types only.

import type { QuotaPoolView, QuotaView } from "../wire/protocol.js";
import { isPlainObject } from "../util/guards.js";

export type QuotaLevel = "warning" | "exceeded";

export type QuotaMeter = {
  id: string;
  label: string;
  usedPercent?: number;
  used?: number;
  limit?: number;
  remaining?: number;
  unit?: string;
  resetsAt?: number;
  /** Close to the limit, or there. */
  level?: QuotaLevel;
};
export type QuotaPool = { id: string; label: string; state?: "available" | "exhausted" | "unavailable"; meters: QuotaMeter[] };
/** One complete snapshot; the next one replaces it. */
export type QuotaStatus = { pools: QuotaPool[] };

const MAX_ENTRIES = 20;
const MAX_FIELD = 80;
/** From here on an agent without a status of its own gets a warning. */
const WARN_PERCENT = 80;

function fieldText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim().slice(0, MAX_FIELD);
  return text.length > 0 ? text : undefined;
}
const amount = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value.slice(0, MAX_ENTRIES) : [];

/** An unknown status is neutral; only without one the percentage decides. */
function levelOf(status: unknown, usedPercent: number | undefined): QuotaLevel | undefined {
  if (status === "warning" || status === "exceeded") return status;
  if ((status !== undefined && status !== null) || usedPercent === undefined || usedPercent < WARN_PERCENT) return undefined;
  return usedPercent >= 100 ? "exceeded" : "warning";
}

function parseMeter(raw: unknown): QuotaMeter | undefined {
  const id = isPlainObject(raw) ? fieldText(raw.meterId) : undefined;
  if (!isPlainObject(raw) || id === undefined) return undefined;
  const usedPercent = amount(raw.usedPercent);
  const used = amount(raw.used);
  const limit = amount(raw.limit);
  const remaining = amount(raw.remaining);
  const unit = fieldText(raw.unit);
  const resetsAt = typeof raw.resetsAt === "string" ? amount(Date.parse(raw.resetsAt)) : undefined;
  const level = levelOf(raw.status, usedPercent);
  return {
    id, label: fieldText(raw.label) ?? id,
    ...(usedPercent !== undefined && usedPercent >= 0 ? { usedPercent } : {}),
    ...(used !== undefined ? { used } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(unit !== undefined ? { unit } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(level !== undefined ? { level } : {}),
  };
}

/** Undefined = not a snapshot at all. A pool state this client does not know is `unavailable`. */
export function parseQuotaStatus(raw: unknown): QuotaStatus | undefined {
  if (!isPlainObject(raw) || !Array.isArray(raw.pools)) return undefined;
  return {
    pools: list(raw.pools).flatMap((entry): QuotaPool[] => {
      const id = isPlainObject(entry) ? fieldText(entry.poolId) : undefined;
      if (!isPlainObject(entry) || id === undefined) return [];
      const { state } = entry;
      return [{
        id, label: fieldText(entry.label) ?? id,
        ...(typeof state !== "string" ? {} : { state: state === "available" || state === "exhausted" ? state : "unavailable" }),
        meters: list(entry.meters).flatMap(meter => parseMeter(meter) ?? []),
      }];
    }),
  };
}

function money(value: number, unit: string | undefined): string {
  const text = String(Math.round(value * 100) / 100);
  if (unit === undefined) return text;
  return /^[A-Z]{3}$/.test(unit) ? `${value.toFixed(2)} ${unit}` : `${text} ${unit}`;
}

/** Empty: the agent named no value. */
function amountText({ used, limit, remaining, unit }: QuotaMeter): string {
  if (used !== undefined) return limit === undefined ? `${money(used, unit)} used` : `${money(used, unit)} of ${money(limit, unit)}`;
  return remaining === undefined ? "" : `${money(remaining, unit)} left`;
}

/** What the clients show; undefined when no meter has a value. */
export function quotaView(status: QuotaStatus | undefined): QuotaView | undefined {
  const pools = (status?.pools ?? []).flatMap(({ label, state, meters }): QuotaPoolView[] => {
    const shown = meters.flatMap((meter): QuotaPoolView["meters"] => {
      const amounts = amountText(meter);
      if (meter.usedPercent === undefined && amounts === "") return [];
      return [{
        label: meter.label,
        ...(meter.usedPercent === undefined ? {} : { percent: Math.round(meter.usedPercent) }),
        ...(amounts === "" ? {} : { amount: amounts }),
        ...(meter.resetsAt === undefined ? {} : { resetsAt: meter.resetsAt }),
        ...(meter.level === undefined ? {} : { level: meter.level }),
      }];
    });
    const note = state === "exhausted" ? "Used up" : state === "unavailable" ? "Not available" : undefined;
    return shown.length === 0 ? [] : [{ label, ...(note === undefined ? {} : { note }), meters: shown }];
  });
  return pools.length === 0 ? undefined : { pools };
}
