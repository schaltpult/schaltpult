// What the transcript says about a context compaction, for every client.

const LABELS = new Map([
  ["in_progress", "Compacting context…"],
  ["completed", "Context compacted"],
  ["failed", "Context compaction failed"],
  ["cancelled", "Context compaction cancelled"],
]);

/** The status is an open enum: an unknown word is shown, at a bounded length, and means nothing here. */
export function compactionLabel(status: string): string {
  return LABELS.get(status) ?? `Context compaction: ${status.replace(/\s+/g, " ").trim().slice(0, 64)}`;
}
