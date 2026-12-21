// Private stopped-work ownership. A stopped chat's unsent text
// and transcript belong to the tab that typed them — never to a surviving
// chat, never broadcast, never replayed as a prompt. Recovery keeps the source
// until the destination commit succeeds; discard is the explicit single-winner
// alternative.

import type { TimelineItem } from "../timeline/types.js";

export type RetainedDraft =
  | { kind: "absent"; revision: number }
  | { kind: "present"; text: string; revision: number };

type RetainedTranscript = { rev: number; items: readonly TimelineItem[] };

export type RetainInput = {
  projectId: string;
  chatId: string;
  tabId: string;
  agentName: string;
  draft: RetainedDraft;
  transcript: RetainedTranscript;
  stoppedAt: number;
};

export type StoppedWorkRecord = Readonly<RetainInput & { recordId: string }>;

/** Owner-facing projection: presence only, never the retained text. */
export type StoppedWorkSummary = {
  recordId: string;
  projectId: string;
  chatId: string;
  agentName: string;
  draft: "absent" | "present";
  transcriptItems: number;
  stoppedAt: number;
};

export type RecoverOutcome =
  | { kind: "recovered"; recordId: string; text: string; revision: number }
  | { kind: "no-work"; recordId: string }
  | { kind: "conflict"; recordId: string }
  | { kind: "bytes-unavailable"; recordId: string }
  | { kind: "unknown" };

export type DiscardOutcome = { kind: "discarded"; recordId: string } | { kind: "unknown" };

export type RecoverCommit = (draft: { kind: "present"; text: string; revision: number }) => void;

export function createStoppedWorkStore(options: { mintId?: () => string; now?: () => number } = {}) {
  let counter = 0;
  const mintId = options.mintId ?? (() => `stopped-${++counter}`);
  const now = options.now ?? Date.now;
  // Keyed by tab ownership: another tab's id can never address this record.
  const records = new Map<string, StoppedWorkRecord>();
  const key = (tabId: string, recordId: string): string => JSON.stringify([tabId, recordId]);

  return {
    retain(input: Omit<RetainInput, "stoppedAt"> & { stoppedAt?: number }): StoppedWorkRecord {
      const draft: RetainedDraft = input.draft.kind === "present"
        ? { kind: "present", text: input.draft.text, revision: input.draft.revision }
        : { kind: "absent", revision: input.draft.revision };
      const record: StoppedWorkRecord = Object.freeze({
        projectId: input.projectId,
        chatId: input.chatId,
        tabId: input.tabId,
        agentName: input.agentName,
        draft,
        transcript: { rev: input.transcript.rev, items: [...input.transcript.items] },
        stoppedAt: input.stoppedAt ?? now(),
        recordId: mintId(),
      });
      records.set(key(record.tabId, record.recordId), record);
      return record;
    },
    summaries(tabId: string): StoppedWorkSummary[] {
      return [...records.values()]
        .filter(record => record.tabId === tabId)
        .map(record => ({
          recordId: record.recordId,
          projectId: record.projectId,
          chatId: record.chatId,
          agentName: record.agentName,
          draft: record.draft.kind,
          transcriptItems: record.transcript.items.length,
          stoppedAt: record.stoppedAt,
        }));
    },
    /** Owner-only lookup; a non-owner tab id is indistinguishable from absent. */
    get(tabId: string, recordId: string): StoppedWorkRecord | undefined {
      return records.get(key(tabId, recordId));
    },
    /**
     * Commit the retained draft to its destination, then release the source.
     * A newer nonempty destination needs an explicit `overwrite` decision; the
     * source survives until `commit` returns. Synchronous single winner: a
     * concurrent discard/recover finds the record gone.
     */
    recover(tabId: string, recordId: string, destination: RetainedDraft, commit: RecoverCommit, resolution?: "overwrite"): RecoverOutcome {
      const record = records.get(key(tabId, recordId));
      if (record === undefined) return { kind: "unknown" };
      if (record.draft.kind === "absent") {
        records.delete(key(tabId, recordId));
        return { kind: "no-work", recordId };
      }
      // Revisions are minted by independent stores (the source chat and the
      // synthetic `:stopped` destination), so they are not comparable. Any
      // existing destination text is newer than the record by definition —
      // it was recovered or typed after retention — and needs an explicit
      // overwrite.
      const hasExistingText = destination.kind === "present" && destination.text.length > 0;
      if (hasExistingText && resolution !== "overwrite") return { kind: "conflict", recordId };
      commit({ kind: "present", text: record.draft.text, revision: record.draft.revision });
      records.delete(key(tabId, recordId));
      return { kind: "recovered", recordId, text: record.draft.text, revision: record.draft.revision };
    },
    discard(tabId: string, recordId: string): DiscardOutcome {
      if (!records.delete(key(tabId, recordId))) return { kind: "unknown" };
      return { kind: "discarded", recordId };
    },
    size: () => records.size,
  };
}
