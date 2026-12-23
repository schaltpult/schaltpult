// Whether sent prompts are saved for "Search earlier prompts"; one rule for
// the settings resolver and both hosts' reads.

export type PromptHistoryMode = "save" | "off";
const DEFAULT_PROMPT_HISTORY: PromptHistoryMode = "save";

export function isPromptHistoryMode(value: unknown): value is PromptHistoryMode {
  return value === "save" || value === "off";
}

export function promptHistoryDiagnostic(raw: unknown): string {
  return `settings.promptHistory must be "save" or "off" — got ${JSON.stringify(raw) ?? String(raw)}`;
}

/** An unknown value saves nothing: it may be a mistyped "off". */
export function normalizePromptHistory(raw: unknown): { value: PromptHistoryMode; diagnostic?: string } {
  if (raw === undefined) return { value: DEFAULT_PROMPT_HISTORY };
  if (isPromptHistoryMode(raw)) return { value: raw };
  return { value: "off", diagnostic: `${promptHistoryDiagnostic(raw)}; no prompts are saved` };
}
