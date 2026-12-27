import type { SubmissionOutcome, SubmissionOwner } from "../../src/chat/submission.js";

/** An owner that hears the settlement and does nothing with it. */
export const silentOwner: SubmissionOwner = { settled() {} };

export type SettlementRecords = {
  settled: Array<{ actionId: string; outcome: string; reason?: string; failureKind?: string }>;
  dropped: string[];
};

/** An owner under a name of its own; drops are recorded apart from settlements. */
export function recordingOwner(actionId: string, records: SettlementRecords): SubmissionOwner {
  return {
    settled(outcome: SubmissionOutcome, detail) {
      if (outcome === "dropped") records.dropped.push(actionId);
      else records.settled.push({ actionId, outcome, ...detail });
    },
  };
}
