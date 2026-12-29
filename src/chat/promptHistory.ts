// The prompts a user sent in one project, for "Search earlier prompts". Full
// texts, unlike the history store's titles, so the user can turn it off, and
// off keeps nothing: what was saved goes too.

import type { WorkspaceStateLike } from "../discovery/consent.js";
import type { Latchable } from "../storage/versionedWriter.js";
import { createWorkspaceWriter, readVersionedPayload } from "../storage/workspaceDocuments.js";
import { isPlainObject } from "../util/guards.js";
import { noopLog, type Log } from "../util/log.js";

export const PROMPT_HISTORY_STORAGE_KEY = "schaltpult.promptHistory";
const VERSION = 1;
export const MAX_PROMPTS = 300;
/** A longer text is most likely pasted data; half of it would be no use. */
export const MAX_PROMPT_LENGTH = 10_000;

type SavedPrompt = {
  readonly text: string;
  readonly at: number;
  readonly agentName: string;
  readonly cwd: string;
  readonly sessionId: string;
};

export type PromptHistory = Latchable & {
  /** Newest first. */
  list(): readonly SavedPrompt[];
  record(prompt: Omit<SavedPrompt, "at">): void;
  /** The session was deleted at the agent: its prompts go too. */
  forget(agentName: string, cwd: string, sessionId: string): void;
  enabled(): boolean;
  /** The setting may have changed: off removes what is saved. */
  settingChanged(): void;
  flush(): Promise<void>;
};

function isPrompt(value: unknown): value is SavedPrompt {
  return isPlainObject(value) && typeof value.text === "string" && typeof value.at === "number"
    && typeof value.agentName === "string" && typeof value.cwd === "string" && typeof value.sessionId === "string";
}

export function createPromptHistory(state: WorkspaceStateLike, deps: { enabled(): boolean; log?: Log; now?(): number }): PromptHistory {
  const now = deps.now ?? Date.now;
  const writer = createWorkspaceWriter(state, deps.log ?? noopLog);
  const stored = readVersionedPayload<unknown[]>(
    state, PROMPT_HISTORY_STORAGE_KEY, VERSION, "prompts",
    (value): value is unknown[] => Array.isArray(value),
  );
  let prompts: SavedPrompt[] = stored === undefined ? [] : stored.filter(isPrompt).slice(-MAX_PROMPTS);

  function save(next: SavedPrompt[]): void {
    prompts = next;
    void writer.write(PROMPT_HISTORY_STORAGE_KEY, { version: VERSION, prompts });
  }
  function settingChanged(): void {
    if (!deps.enabled() && prompts.length > 0) save([]);
  }
  return {
    enabled: deps.enabled,
    settingChanged,
    list() {
      settingChanged();
      return [...prompts].reverse();
    },
    record(prompt) {
      settingChanged();
      if (!deps.enabled() || prompt.text.trim() === "" || prompt.text.length > MAX_PROMPT_LENGTH) return;
      save([...prompts.filter(known => known.text !== prompt.text), { ...prompt, at: now() }].slice(-MAX_PROMPTS));
    },
    forget(agentName, cwd, sessionId) {
      const kept = prompts.filter(known => known.agentName !== agentName || known.cwd !== cwd || known.sessionId !== sessionId);
      if (kept.length < prompts.length) save(kept);
    },
    latch: () => writer.latch(),
    flush: () => writer.flush(),
  };
}
