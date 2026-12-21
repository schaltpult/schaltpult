// The pure resume decision. Inputs are measured booleans; the
// table is the proof rule. A missing beacon is unknown, never
// proof of duplication; liveness is the second signal.

export type ResumeInputs = {
  known: boolean;
  evicted: boolean;
  ownerLive: boolean;
  beaconRecorded: boolean;
  projectMatches: boolean;
};

export type ResumeDecision = { kind: "resume" } | { kind: "fresh"; reason: "unknown" | "duplicate" | "evicted" };

export function decideResume(inputs: ResumeInputs): ResumeDecision {
  if (inputs.evicted) return { kind: "fresh", reason: "evicted" };
  // A foreign claim discloses nothing, not even eviction.
  if (!inputs.known || !inputs.projectMatches) return { kind: "fresh", reason: "unknown" };
  if (inputs.beaconRecorded || !inputs.ownerLive) return { kind: "resume" };
  return { kind: "fresh", reason: "duplicate" };
}
