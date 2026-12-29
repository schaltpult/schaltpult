// Shared sanitized projection primitives for the debug and standalone reports.
// Pure: no node, no DOM. Every builder keeps its own output shape.

import { isPlainObject } from "./guards.js";

/** A string leaf or "" — non-strings are never echoed. */
export const str = (v: unknown): string => (typeof v === "string" ? v : "");

type LayerField<K extends string> = {
  out: K;
  key: string;
  present: (value: unknown) => boolean;
};

/** Presence projection of raw layer objects to a fixed boolean shape. */
export function layerBooleans<K extends string>(raw: unknown, fields: readonly LayerField<K>[]): Record<K, boolean> {
  const record = isPlainObject(raw) ? raw : undefined;
  const out = {} as Record<K, boolean>;
  for (const field of fields) out[field.out] = record !== undefined && field.present(record[field.key]);
  return out;
}

/** Inspect-style layer presence: any defined value counts. */
export const anyDefined = (value: unknown): boolean => value !== undefined;

/** Already-boolean layer fact: only an explicit true counts. */
export const isTrue = (value: unknown): boolean => value === true;

/** Validated negotiated-version facts; a malformed version drops the record. */
export type ProtocolFacts = { version: 1 | 2; fellBackFromV2: boolean };

export function negotiatedFacts(version: unknown, fellBackFromV2: unknown): ProtocolFacts | undefined {
  if (version !== 1 && version !== 2) return undefined;
  return { version, fellBackFromV2: fellBackFromV2 === true };
}

/** Wire-facing negotiated fields: protocolVersion and, only when true, fellBackFromV2. */
export function negotiationView(facts: ProtocolFacts | undefined): { protocolVersion?: 1 | 2; fellBackFromV2?: true } {
  if (facts === undefined) return {};
  return {
    protocolVersion: facts.version,
    ...(facts.fellBackFromV2 ? { fellBackFromV2: true as const } : {}),
  };
}
