// Pure byte-owner vocabulary: owner tuples, display facts, the id parser and
// the one-way runtime tag. No state, no store; the owning store lives in
// byteOwnership.ts and re-exports all of these for existing importers.

import { createHash } from "node:crypto";

/** A tab's live draft for one chat — the only owner that may accept bytes. */
export type DraftOwner = {
  kind: "draft";
  /** The server-minted tab-context token that accepted the bytes. */
  tabId: string;
  chatId: string;
};

/** An accepted submission: the bytes belong to one action id until sent. */
export type SubmissionOwner = {
  kind: "submission";
  chatId: string;
  actionId: string;
};

/** A chat-owned failed row keeps the bytes of its submission
 * for the runtime's life — never a tab's. */
export type FailedOwner = {
  kind: "failed";
  chatId: string;
  actionId: string;
};

/** A stopped tab's retained draft keeps its own bytes, keyed by the
 * tab that typed them and its private record. */
export type RetainedOwner = {
  kind: "retained";
  tabId: string;
  recordId: string;
};

export type ByteOwner = DraftOwner | SubmissionOwner | FailedOwner | RetainedOwner;

export type ByteAcceptResult = { ok: true; id: string } | { ok: false; rejection: string };

/** The display facts a Duplicate may copy. Never the draft,
 * never a byte buffer — only what a chip shows. */
export type DraftDisplayFacts = {
  readonly name: string;
  readonly size: number;
  readonly kind: "file" | "image" | "audio";
};

/** One owner's entry as the clone payload sees it. */
export type DraftFact = DraftDisplayFacts & { readonly sourceId: string };

/** A stored entry's lifecycle. `ready` is the accepted default. */
export type EntryState = "ready" | "reading" | "copy-pending" | "unavailable";

/** The acceptance path a reading entry will use when its bytes arrive. */
export type ReadingVia = "picker" | "paste";

/** One entry as the chip projection sees it — no draft, no bytes. */
export type ByteEntryView = DraftDisplayFacts & {
  readonly id: string;
  readonly state: EntryState;
  readonly reason?: "copy" | "snapshot";
  /** The draft's own send-time error, when a ready draft carries one. */
  readonly error?: string;
};

export function sameOwner(a: ByteOwner, b: ByteOwner): boolean {
  switch (a.kind) {
    case "draft":
      return b.kind === "draft" && a.tabId === b.tabId && a.chatId === b.chatId;
    case "submission":
      return b.kind === "submission" && a.chatId === b.chatId && a.actionId === b.actionId;
    case "failed":
      return b.kind === "failed" && a.chatId === b.chatId && a.actionId === b.actionId;
    case "retained":
      return b.kind === "retained" && a.tabId === b.tabId && a.recordId === b.recordId;
  }
}

/** The one-way runtime tag. A hex sha256 prefix of the
 * server's per-start runtime id, so an id minted by an earlier runtime is
 * recognisable without the runtime id ever leaving the host. */
export function runtimeTagOf(runtimeId: string): string {
  return createHash("sha256").update(runtimeId).digest("hex").slice(0, 8);
}

/** The minted id shape (`up-TAG-N`). Anchored and closed: a path, traversal
 * string, empty or oversized string or anything else is not an id and is
 * never parsed. The counter is bounded well inside a safe integer. */
const UPLOAD_ID = /^up-([0-9a-f]{8})-([1-9][0-9]{0,8})$/;

export function parseUploadId(id: string): { tag: string; counter: number } | undefined {
  const match = UPLOAD_ID.exec(id);
  return match === null ? undefined : { tag: match[1]!, counter: Number(match[2]!) };
}
