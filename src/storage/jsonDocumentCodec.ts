// Shared read/serialize codec for the six versioned JSON document stores. It
// owns only the steps that are textually identical today: the readFile call,
// ENOENT as an empty document, the read-fault text, the parse-failure text
// (with an option to omit the parser message), the root-object check, the
// version gate and the pretty-printed trailing-newline serialization. Store
// result types, fault mapping, payload schemas, diagnostics and mutation
// protocols stay with each store.

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "../util/errorMessage.js";
import { getOwnValue, setOwnValue } from "./dictionary.js";
import { isPlainObject } from "../util/guards.js";

type JsonDocumentErrorKind = "unreadable" | "malformed" | "unsupported-version";
type JsonRecordStoreErrorKind = JsonDocumentErrorKind | "state-dir";

type JsonDocumentRead =
  | { status: "empty" }
  | { status: "ready"; document: Record<string, unknown> }
  | { status: "error"; kind: JsonDocumentErrorKind; detail: string };

type ReadJsonDocumentOptions = {
  /** Accepted envelope versions; a missing version takes the failure branch. */
  versions: readonly number[];
  /** Document label in the version detail (`settings`, `model favorites`, …);
   * omitted by history, whose detail has no label. */
  label?: string;
  /** Append the parser message to the malformed detail; history omits it. */
  includeParserMessage?: boolean;
};

export async function readJsonDocument(path: string, options: ReadJsonDocumentOptions): Promise<JsonDocumentRead> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "empty" };
    return { status: "error", kind: "unreadable", detail: `cannot read ${path}: ${errorMessage(error)}` };
  }
  return parseJsonDocument(path, raw, options);
}

/** Synchronous twin for stores whose read is part of a synchronous query path. */
export function readJsonDocumentSync(path: string, options: ReadJsonDocumentOptions): JsonDocumentRead {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "empty" };
    return { status: "error", kind: "unreadable", detail: `cannot read ${path}: ${errorMessage(error)}` };
  }
  return parseJsonDocument(path, raw, options);
}

function parseJsonDocument(path: string, raw: string, options: ReadJsonDocumentOptions): JsonDocumentRead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const suffix = options.includeParserMessage === false ? "" : `: ${errorMessage(error)}`;
    return { status: "error", kind: "malformed", detail: `malformed JSON in ${path}${suffix}` };
  }
  if (!isPlainObject(parsed)) {
    return { status: "error", kind: "malformed", detail: `${path} must be a JSON object` };
  }
  if (!options.versions.includes(parsed.version as number)) {
    const label = options.label === undefined ? "" : `${options.label} `;
    return {
      status: "error",
      kind: "unsupported-version",
      detail: `unsupported ${label}version ${JSON.stringify(parsed.version)} in ${path}`,
    };
  }
  return { status: "ready", document: parsed };
}

export function serializeJsonDocument(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

type VersionedRecordsState<Entry> =
  | { state: "ready"; entries: Entry[]; extras: Record<string, unknown>; diagnostics: string[] }
  | { state: "error"; error: { kind: JsonRecordStoreErrorKind; detail: string }; diagnostics: string[] };

export type VersionedRecordValidation<Entry> =
  | { ok: false; reason: string }
  | {
      ok: true;
      id: string;
      entry: Entry;
      diagnostics?: readonly string[];
      /** Runs after the duplicate check, before the entry is staged. */
      onAccepted?: () => void;
    };

type VersionedRecordsReadOptions<Entry> = {
  /** Already-resolved state root, or its error detail. */
  stateDir: { ok: true; stateDir: string } | { ok: false; detail: string };
  /** Diagnostics a state-dir failure reports (default: the detail alone). */
  stateDirErrorDiagnostics?(detail: string): string[];
  /** Diagnostics carried into ready and empty states (state-dir resolution). */
  baseDiagnostics?: readonly string[];
  /** Append base diagnostics after an unreadable error detail. */
  includeBaseOnUnreadable?: boolean;
  fileName: string;
  versions: readonly number[];
  label: string;
  /** Field holding the record array; also omitted from `extras`. */
  recordsKey: string;
  /** Text pieces of the per-record diagnostics. */
  diagnostics: { document: string; noun: string; idField: string };
  validate(value: unknown): VersionedRecordValidation<Entry>;
  rawEntry(raw: unknown): Entry;
};

/** The shared read pass of the versioned record-array stores: state-dir
 * mapping, document read, record validation, duplicate skipping and extras. */
export async function readVersionedRecordsState<Entry>(
  options: VersionedRecordsReadOptions<Entry>,
): Promise<VersionedRecordsState<Entry>> {
  if (!options.stateDir.ok) {
    const { detail } = options.stateDir;
    const diagnostics = options.stateDirErrorDiagnostics === undefined ? [detail] : options.stateDirErrorDiagnostics(detail);
    return { state: "error", error: { kind: "state-dir", detail }, diagnostics };
  }
  const path = join(options.stateDir.stateDir, options.fileName);
  const read = await readJsonDocument(path, { versions: options.versions, label: options.label });
  const base = options.baseDiagnostics ?? [];
  if (read.status === "empty") return { state: "ready", entries: [], extras: {}, diagnostics: [...base] };
  if (read.status === "error") {
    const diagnostics = options.includeBaseOnUnreadable === true && read.kind === "unreadable"
      ? [read.detail, ...base]
      : [read.detail];
    return { state: "error", error: { kind: read.kind, detail: read.detail }, diagnostics };
  }
  const records: unknown = read.document[options.recordsKey];
  if (!Array.isArray(records)) {
    const detail = `${path} must carry a ${options.recordsKey} array`;
    return { state: "error", error: { kind: "malformed", detail }, diagnostics: [detail] };
  }
  const diagnostics: string[] = [...base];
  const entries: Entry[] = [];
  const seen = new Set<string>();
  (records as readonly unknown[]).forEach((value, index) => {
    const result = options.validate(value);
    if (!result.ok) {
      diagnostics.push(`${options.diagnostics.document}: ${options.diagnostics.noun} #${index} ${result.reason} (skipped)`);
      entries.push(options.rawEntry(value));
      return;
    }
    if (seen.has(result.id)) {
      diagnostics.push(`${options.diagnostics.document}: ${options.diagnostics.noun} #${index} repeats ${options.diagnostics.idField} (skipped)`);
      entries.push(options.rawEntry(value));
      return;
    }
    seen.add(result.id);
    if (result.diagnostics !== undefined) diagnostics.push(...result.diagnostics);
    result.onAccepted?.();
    entries.push(result.entry);
  });
  return { state: "ready", entries, extras: omitKeys(read.document, ["version", options.recordsKey]), diagnostics };
}

/** Every own key of `record` except `known`, in original order. */
export function omitKeys(record: Record<string, unknown>, known: readonly string[]): Record<string, unknown> {
  const extras: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (known.includes(key)) continue;
    setOwnValue(extras, key, getOwnValue(record, key));
  }
  return extras;
}

/** Known entries first, then the unknown top-level keys in their original order. */
export function serializeKnownFirst(known: ReadonlyArray<readonly [string, unknown]>, extras: Record<string, unknown>): string {
  const document: Record<string, unknown> = {};
  for (const [key, value] of known) setOwnValue(document, key, value);
  for (const key of Object.keys(extras)) setOwnValue(document, key, getOwnValue(extras, key));
  return serializeJsonDocument(document);
}
