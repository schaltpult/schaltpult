// v2 agent terminals: fields patch like tool calls; output is a base64 byte
// snapshot and chunks append raw base64.

import {
  type NormalizedTerminalExitStatus,
  type NormalizedTerminalFields,
  type NormalizedTerminalSize,
  type NormalizedUpdate,
  type Patch,
} from "../../normalized.js";
import { keepOnMalformed } from "../../patchFields.js";
import { isPlainObject, nonEmptyString } from "../../../util/guards.js";
import { capabilitiesPatch, drop, stringPatch, type V2Update } from "./patches.js";

function terminalSizeOf(raw: unknown): NormalizedTerminalSize | undefined {
  if (!isPlainObject(raw)) return undefined;
  const { cols, rows } = raw;
  if (typeof cols !== "number" || typeof rows !== "number") return undefined;
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols <= 0 || rows <= 0) return undefined;
  return { cols, rows };
}

function terminalOutputSnapshotOf(raw: unknown): string | undefined {
  if (!isPlainObject(raw) || typeof raw.data !== "string") return undefined;
  // Raw base64 by design; V6 decodes per terminal with a streaming decoder.
  return raw.data;
}

function terminalExitStatusOf(raw: unknown): NormalizedTerminalExitStatus | undefined {
  if (!isPlainObject(raw)) return undefined;
  const exitCode = raw.exitCode;
  const signal = raw.signal;
  if (exitCode !== undefined && exitCode !== null && !Number.isInteger(exitCode)) return undefined;
  if (signal !== undefined && signal !== null && typeof signal !== "string") return undefined;
  return {
    exitCode: typeof exitCode === "number" ? exitCode : null,
    signal: typeof signal === "string" ? signal : null,
  };
}

/** Three-state terminal field: omitted = keep, null = clear, parsed = set.
 *  An unparseable value keeps the current field. */
function terminalFieldPatch<T>(update: V2Update, key: string, parse: (raw: unknown) => T | undefined): Patch<T> {
  return keepOnMalformed(update[key], (value) => parse(value));
}

export function terminalUpdate(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.terminalId)) return drop();
  const capabilities = capabilitiesPatch(update);
  const fields: NormalizedTerminalFields = {
    command: stringPatch(update, "command"),
    cwd: stringPatch(update, "cwd"),
    size: terminalFieldPatch(update, "size", terminalSizeOf),
    output: terminalFieldPatch(update, "output", terminalOutputSnapshotOf),
    exitStatus: terminalFieldPatch(update, "exitStatus", terminalExitStatusOf),
    ...(capabilities !== undefined ? { capabilities } : {}),
  };
  return [{ kind: "terminal", terminalId: update.terminalId, fields }];
}

export function terminalChunk(update: V2Update): NormalizedUpdate[] {
  if (!nonEmptyString(update.terminalId)) return drop();
  if (typeof update.data !== "string") return drop();
  return [{ kind: "terminalChunk", terminalId: update.terminalId, data: update.data }];
}
