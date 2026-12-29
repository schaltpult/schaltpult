// Browser-safe wire contract: captured-body frames.
// Type-only — no runtime imports.

/** Stable, text-free capture refusal codes. Mirrors the
 * plan-01 outcome vocabulary; a reason is a code, never a message or path. */
export type CapturedBodyReason =
  | "missing"
  | "truncated"
  | "unavailable"
  | "stale"
  | "child-scope-unavailable";

/** The answer carries the opaque handle and display facts only; no body text
 * crosses here. */
export type CapturedBodyAnswerFrame = {
  t: "captured/answer";
  projectId: string;
  chatId: string;
  /** Present iff the answer belongs to the displayed child. */
  childId?: string;
  toolCallId: string;
  token: string;
  field: "input" | "output";
};

/** Refusal names the requested field with bounded ids and a code only. */
export type CapturedBodyRefusalFrame = {
  t: "captured/refused";
  projectId: string;
  chatId: string;
  childId?: string;
  toolCallId: string;
  field: "input" | "output";
  reason: CapturedBodyReason;
};

/** Host-confirmed copy outcome; never optimistic, never client text. */
export type CapturedBodyCopyOutcomeFrame = {
  t: "captured/copy-outcome";
  chatId: string;
  childId?: string;
  toolCallId: string;
  field: "input" | "output";
  outcome: "copied" | "missing" | "no-adapter" | "failed";
};

/** The host-retained raw body released to the owning page so
 * its clipboard bridge can perform the write. The page answers with
 * `captured/copy-result` and never sends text back. */
export type CapturedCopyTextFrame = {
  t: "captured/copy-text";
  token: string;
  chatId: string;
  childId?: string;
  toolCallId: string;
  field: "input" | "output";
  text: string;
};

export type CapturedFrames =
  | CapturedBodyAnswerFrame
  | CapturedBodyRefusalFrame
  | CapturedBodyCopyOutcomeFrame
  | CapturedCopyTextFrame;
