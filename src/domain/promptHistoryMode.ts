// Whether the texts of sent prompts (`promptHistory`) and of unsent ones
// (`keepUnsent`) are saved; one rule for the settings resolver and both hosts' reads.

import { invalidSettingDiagnostic } from "./settingsDiagnostic.js";

type SaveMode = "save" | "off";
export type PromptHistoryMode = SaveMode;
export type KeepUnsentMode = SaveMode;
const DEFAULT_SAVE_MODE: SaveMode = "save";

export function isSaveMode(value: unknown): value is SaveMode {
  return value === "save" || value === "off";
}
export const isPromptHistoryMode = isSaveMode;

function diagnosticOf(key: string, raw: unknown): string {
  return invalidSettingDiagnostic(key, `"save" or "off"`, raw);
}
export const promptHistoryDiagnostic = (raw: unknown): string => diagnosticOf("promptHistory", raw);
export const keepUnsentDiagnostic = (raw: unknown): string => diagnosticOf("keepUnsent", raw);

/** An unknown value saves nothing: it may be a mistyped "off". */
function normalize(raw: unknown, diagnostic: () => string): { value: SaveMode; diagnostic?: string } {
  if (raw === undefined) return { value: DEFAULT_SAVE_MODE };
  if (isSaveMode(raw)) return { value: raw };
  return { value: "off", diagnostic: diagnostic() };
}
export function normalizePromptHistory(raw: unknown): { value: PromptHistoryMode; diagnostic?: string } {
  return normalize(raw, () => `${promptHistoryDiagnostic(raw)}; no prompts are saved`);
}
export function normalizeKeepUnsent(raw: unknown): { value: KeepUnsentMode; diagnostic?: string } {
  return normalize(raw, () => `${keepUnsentDiagnostic(raw)}; no unsent messages are saved`);
}
