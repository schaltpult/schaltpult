// Host-only byte-owning store. Concrete browser bytes live
// here and nowhere else: ids are host-minted and opaque (`up-TAG-N`), and a
// resolve requires the exact owner tuple — never a client path, handle or
// descriptor. One owner at a time; transfers are all-or-nothing and a
// rejected acceptance mutates nothing.
//
// An entry also has a lifecycle. `reading` holds display facts
// only until the acceptance runs; `copy-pending` is a Duplicate's own handle
// linked to the reading root; `unavailable` is an explicit truth, never a
// silent drop. Every copy has its own id and owner; only the immutable byte
// buffer is shared.
//
// Owner tuples, display facts, id parsing and the runtime tag live in
// byteOwner.ts and are re-exported here. Boundaries (enforced by
// test/byteOwnership.test.ts): no vscode, fs, path, network or editor import
// may enter this module, and no byte, base64 or owner tuple is ever put on a
// frame from here.

import { randomBytes } from "node:crypto";
import { heldByteTotal, type AttachmentDraft } from "../attachments/attachmentDraft.js";
import { appendClientFile } from "../attachments/clientFile.js";
import { MAX_ATTACHMENTS_PER_CHAT, MAX_CLIENT_FILE_TOTAL_BYTES } from "../attachments/limits.js";
import { appendPastedImage } from "../attachments/pasteImage.js";
import { createEmitter } from "../util/emitter.js";
import {
  parseUploadId,
  sameOwner,
  type ByteAcceptResult,
  type ByteEntryView,
  type ByteOwner,
  type DraftDisplayFacts,
  type DraftFact,
  type DraftOwner,
  type EntryState,
  type FailedOwner,
  type ReadingVia,
} from "./byteOwner.js";

export { parseUploadId, runtimeTagOf, sameOwner } from "./byteOwner.js";
export type {
  ByteAcceptResult,
  ByteEntryView,
  ByteOwner,
  DraftDisplayFacts,
  DraftFact,
  DraftOwner,
  EntryState,
  FailedOwner,
  ReadingVia,
  SubmissionOwner,
} from "./byteOwner.js";

type RecoveryMoveMode = "direct" | "replace" | "append";

type ByteResolveResult =
  | { ok: true; drafts: AttachmentDraft[] }
  | { ok: false; reason: ByteRefusalReason };

/** Why a claimed id cannot be used. `old-runtime` is decided
 * from the tag alone, before any ownership lookup. */
type ByteRefusalReason = "unavailable" | "pending" | "old-runtime";

type ReadingCompletion = { ok: true } | { ok: false; rejection: string };

/** A draft owner changed; the channel re-posts that chat's chips. */
type ByteChangeEvent = { readonly tabId: string; readonly chatId: string };

export type ByteOwnership = {
  /** Accept one browser file after the shared caps/sniff; nothing on refusal. */
  acceptClientFile(
    owner: DraftOwner,
    input: { bytes: Uint8Array; fileName?: string; declaredMime?: string },
  ): ByteAcceptResult;
  /** Accept one pasted bitmap through the unchanged
   * appendPastedImage; a rejection keeps every existing draft untouched. */
  acceptPastedImage(
    owner: DraftOwner,
    input: { bytes: Uint8Array; fileName?: string; declaredMime?: string },
  ): ByteAcceptResult;
  /** This owner's ready drafts in insertion order (host use only). */
  draftsOf(owner: ByteOwner): AttachmentDraft[];
  /** This owner's entries as display facts for a Duplicate. */
  describeDrafts(owner: ByteOwner): DraftFact[];
  /** Mint a copy for another owner — a fresh host id owned
   * by the destination, sharing only immutable host bytes. */
  cloneDraft(
    source: DraftOwner,
    sourceId: string,
    destination: DraftOwner,
    display: DraftDisplayFacts,
  ): string | undefined;
  /** Begin a host read; the entry holds display facts only. */
  beginReading(owner: DraftOwner, input: DraftDisplayFacts & { via: ReadingVia }): string;
  /** Finish the read through the unchanged acceptance; the entry keeps
   * its id on success, and the shared rejection removes it. */
  completeReading(
    owner: DraftOwner,
    id: string,
    input: { bytes: Uint8Array; fileName?: string; declaredMime?: string },
  ): ReadingCompletion | undefined;
  /** Every entry of this owner with its state, for the chip projection. */
  entriesOf(owner: ByteOwner): ByteEntryView[];
  /** Observe draft-owner transitions; returns the unsubscribe. */
  onChange(listener: (event: ByteChangeEvent) => void): () => void;
  /** Resolve send-time ids against exactly this owner tuple. */
  resolveDraft(owner: ByteOwner, ids: readonly string[]): ByteResolveResult;
  /** Classify a client-claimed id without any entry or filesystem
   * effect. `old-runtime` means the id carries another runtime's tag. */
  classifyId(id: string): "own" | "old-runtime" | "unusable";
  /** Remove one id owned by this tuple; false for anything else. */
  remove(owner: ByteOwner, id: string): boolean;
  /** Move every id atomically, or none. */
  transfer(ids: readonly string[], from: ByteOwner, to: ByteOwner): boolean;
  /** Move everything one owner holds to another, atomically.
   * Returns the moved ids (empty when the source holds nothing). */
  transferOwner(from: ByteOwner, to: ByteOwner): string[];
  /** True only when this owner holds every one of the ids. */
  holdsAll(owner: ByteOwner, ids: readonly string[]): boolean;
  /** Validate then move, then (Replace only) release the
   * destination's previous ids. Returns the moved ids, or undefined when a
   * required id is not held by the failed owner — in which case nothing
   * changes. */
  recoverToDraft(
    failed: FailedOwner,
    destination: DraftOwner,
    finalIds: readonly string[],
    mode: RecoveryMoveMode,
  ): string[] | undefined;
  /** Move one tab's draft bytes for one chat to its retained record. */
  retainDrafts(tabId: string, chatId: string, recordId: string): number;
  /** Re-bind a retained record's bytes to the recovering tab's own
   * draft for the synthetic stopped-chat key. */
  rebindRetained(tabId: string, recordId: string, draftChatId: string): number;
  /** Release one tab's draft and retained owners only. */
  releaseTab(tabId: string): void;
  /** Release remaining draft owners of one chat in every tab. */
  retireChat(chatId: string): void;
  /** Free everything one owner holds. */
  releaseOwner(owner: ByteOwner): void;
  /** The current owner tuple of one id, or undefined. Read-only;
   * the result is never serialized. */
  ownerOf(id: string): ByteOwner | undefined;
  size(): number;
  dispose(): void;
};

type Entry = {
  owner: ByteOwner;
  state: EntryState;
  /** Present only while ready. */
  draft?: AttachmentDraft;
  /** Display facts for every state — never bytes. */
  facts: DraftDisplayFacts;
  /** copy-pending and unavailable only. */
  reason?: "copy" | "snapshot";
  /** copy-pending only: the id of the root reading entry. */
  rootId?: string;
  /** reading only: the ids of every entry linked to this root. */
  links?: Set<string>;
  /** reading only: which acceptance will run at completion. */
  via?: ReadingVia;
};

function draftFacts(draft: AttachmentDraft): DraftDisplayFacts {
  return { name: draft.name, size: draft.size, kind: draft.kind };
}

function mintTag(): string {
  return randomBytes(4).toString("hex");
}

export function createByteOwnership(opts: { runtimeTag?: string } = {}): ByteOwnership {
  const tag = opts.runtimeTag ?? mintTag();
  // A tag that cannot appear in a parseable id would make every minted handle
  // unusable; refuse it at the seam instead of failing silently at resolve.
  if (!/^[0-9a-f]{8}$/.test(tag)) throw new Error("byte ownership: runtimeTag must be 8 hex characters");
  const entries = new Map<string, Entry>();
  const listeners = createEmitter<[ByteChangeEvent]>();
  let seq = 0;
  let disposed = false;

  const mintId = (): string => `${`up-${tag}`}-${++seq}`;

  const classifyId = (id: string): "own" | "old-runtime" | "unusable" => {
    const parsed = parseUploadId(id);
    if (parsed === undefined) return "unusable";
    return parsed.tag === tag ? "own" : "old-runtime";
  };

  const ownedEntries = (owner: ByteOwner): Array<{ id: string; entry: Entry }> => {
    const found: Array<{ id: string; entry: Entry }> = [];
    for (const [id, entry] of entries) {
      if (sameOwner(entry.owner, owner)) found.push({ id, entry });
    }
    return found;
  };

  const readyDrafts = (owner: ByteOwner): AttachmentDraft[] =>
    ownedEntries(owner)
      .filter(({ entry }) => entry.state === "ready" && entry.draft !== undefined)
      .map(({ entry }) => entry.draft!);

  const emit = (owner: ByteOwner): void => {
    if (disposed || owner.kind !== "draft") return;
    listeners.emit({ tabId: owner.tabId, chatId: owner.chatId });
  };

  /** Delete one entry. A reading root's linked copies become unavailable —
   * never a silent disappearance — and a copy unlinks from its root. */
  const dropEntry = (id: string): void => {
    const entry = entries.get(id);
    if (entry === undefined) return;
    entries.delete(id);
    emit(entry.owner);
    if (entry.rootId !== undefined) entries.get(entry.rootId)?.links?.delete(id);
    if (entry.state !== "reading" || entry.links === undefined) return;
    for (const copyId of entry.links) {
      const copy = entries.get(copyId);
      if (copy === undefined) continue;
      entries.set(copyId, { ...copy, state: "unavailable", reason: "snapshot", draft: undefined, via: undefined });
      emit(copy.owner);
    }
  };

  /** Reassign the owner of already-validated ids. */
  const reassignOwner = (ids: readonly string[], to: ByteOwner): void => {
    for (const id of ids) {
      const entry = entries.get(id)!;
      entries.set(id, { ...entry, owner: to });
    }
  };

  /** Drop every entry matching the predicate; snapshot first so drops cannot skip entries. */
  const dropEntriesWhere = (predicate: (entry: Entry, id: string) => boolean): void => {
    for (const [id, entry] of [...entries]) if (predicate(entry, id)) dropEntry(id);
  };

  const transferOwner = (from: ByteOwner, to: ByteOwner): string[] => {
    if (disposed) return [];
    const moved = ownedEntries(from).map(({ id }) => id);
    reassignOwner(moved, to);
    return moved;
  };

  /** Shared body of `acceptClientFile` and `acceptPastedImage`: each supplies
   * its own append rule and fallback text; the id and the ready entry are
   * stored the same way. */
  function acceptAppendedDraft(
    owner: DraftOwner,
    input: { bytes: Uint8Array; fileName?: string; declaredMime?: string },
    append: (
      existing: readonly AttachmentDraft[],
      input: { bytes: Uint8Array; fileName?: string; declaredMime?: string },
    ) => { accepted?: AttachmentDraft; rejection?: string },
    fallbackRejection: string,
  ): ByteAcceptResult {
    if (disposed) return { ok: false, rejection: "Attachment storage is closed." };
    const result = append(readyDrafts(owner), input);
    if (result.rejection !== undefined || result.accepted === undefined) {
      return { ok: false, rejection: result.rejection ?? fallbackRejection };
    }
    const id = mintId();
    const draft: AttachmentDraft = { ...result.accepted, id };
    entries.set(id, { owner, state: "ready", draft, facts: draftFacts(draft) });
    return { ok: true, id };
  }

  return {
    acceptClientFile(owner, input) {
      return acceptAppendedDraft(owner, input, appendClientFile, "The file was not added.");
    },
    acceptPastedImage(owner, input) {
      return acceptAppendedDraft(owner, input, appendPastedImage, "The pasted image was not added.");
    },
    draftsOf(owner) {
      if (disposed) return [];
      return readyDrafts(owner);
    },
    describeDrafts(owner) {
      if (disposed) return [];
      return ownedEntries(owner).map(({ id, entry }) => ({ sourceId: id, ...entry.facts }));
    },
    cloneDraft(source, sourceId, destination, display) {
      if (disposed) return undefined;
      const entry = entries.get(sourceId);
      const id = mintId();
      if (entry === undefined || !sameOwner(entry.owner, source)) {
        // The source lost the attachment before this clone consumed it
        // — name and size are all the truth that remains.
        entries.set(id, { owner: destination, state: "unavailable", reason: "snapshot", facts: { ...display } });
        emit(destination);
        return id;
      }
      switch (entry.state) {
        case "ready": {
          const draft = entry.draft!;
          entries.set(id, { owner: destination, state: "ready", draft: { ...draft, id }, facts: entry.facts });
          break;
        }
        case "reading": {
          // A copy of a reading upload is pending on this copy — never usable.
          entry.links = entry.links ?? new Set<string>();
          entry.links.add(id);
          entries.set(sourceId, entry);
          entries.set(id, { owner: destination, state: "copy-pending", reason: "copy", rootId: sourceId, facts: { ...entry.facts } });
          break;
        }
        case "copy-pending": {
          const rootId = entry.rootId ?? sourceId;
          entries.get(rootId)?.links?.add(id);
          entries.set(id, { owner: destination, state: "copy-pending", reason: "copy", rootId, facts: { ...entry.facts } });
          break;
        }
        case "unavailable": {
          entries.set(id, { owner: destination, state: "unavailable", reason: "snapshot", facts: { ...entry.facts } });
          break;
        }
      }
      emit(destination);
      return id;
    },
    beginReading(owner, input) {
      if (disposed) return "";
      const id = mintId();
      entries.set(id, {
        owner,
        state: "reading",
        facts: { name: input.name, size: input.size, kind: input.kind },
        via: input.via,
        links: new Set<string>(),
      });
      emit(owner);
      return id;
    },
    completeReading(_owner, id, input) {
      if (disposed) return undefined;
      const entry = entries.get(id);
      if (entry === undefined || entry.state !== "reading") return undefined;
      // The entry's own owner is the acceptance authority: it may have moved
      // (retained) while the read was in flight, and the ids never leave the host.
      const accepted = entry.via === "paste"
        ? appendPastedImage(readyDrafts(entry.owner), input)
        : appendClientFile(readyDrafts(entry.owner), input);
      if (accepted.rejection !== undefined || accepted.accepted === undefined) {
        const rejection = accepted.rejection ?? "The file was not added.";
        dropEntry(id);
        return { ok: false, rejection };
      }
      const draft: AttachmentDraft = { ...accepted.accepted, id };
      entries.set(id, {
        owner: entry.owner,
        state: "ready",
        draft,
        facts: draftFacts(draft),
        ...(entry.links !== undefined ? { links: entry.links } : {}),
      });
      emit(entry.owner);
      // Every linked copy becomes ready under its own id, sharing only the
      // immutable host bytes.
      for (const copyId of entry.links ?? []) {
        const copy = entries.get(copyId);
        if (copy === undefined || copy.state !== "copy-pending") continue;
        entries.set(copyId, { ...copy, state: "ready", draft: { ...draft, id: copyId }, facts: draftFacts(draft) });
        emit(copy.owner);
      }
      return { ok: true };
    },
    entriesOf(owner) {
      if (disposed) return [];
      return ownedEntries(owner).map(({ id, entry }) => ({
        id,
        ...entry.facts,
        state: entry.state,
        ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
        ...(entry.draft?.sendError !== undefined ? { error: entry.draft.sendError } : {}),
      }));
    },
    onChange(listener) {
      return listeners.on(listener);
    },
    resolveDraft(owner, ids) {
      if (disposed) return { ok: false, reason: "unavailable" };
      const seen = new Set<string>();
      const drafts: AttachmentDraft[] = [];
      for (const id of ids) {
        // The runtime tag is evaluated first — an id minted by
        // another runtime is never looked up as if this one had minted it.
        const classification = classifyId(id);
        if (classification === "old-runtime") return { ok: false, reason: "old-runtime" };
        if (classification === "unusable") return { ok: false, reason: "unavailable" };
        if (id.length === 0 || seen.has(id)) return { ok: false, reason: "unavailable" };
        seen.add(id);
        const entry = entries.get(id);
        if (entry === undefined || !sameOwner(entry.owner, owner)) return { ok: false, reason: "unavailable" };
        // A non-ready handle is never usable and never mutates.
        if (entry.state !== "ready" || entry.draft === undefined) {
          return { ok: false, reason: entry.state === "unavailable" ? "unavailable" : "pending" };
        }
        drafts.push(entry.draft);
      }
      return { ok: true, drafts };
    },
    classifyId,
    remove(owner, id) {
      if (disposed) return false;
      const entry = entries.get(id);
      if (entry === undefined || !sameOwner(entry.owner, owner)) return false;
      dropEntry(id);
      return true;
    },
    transfer(ids, from, to) {
      if (disposed) return false;
      const seen = new Set<string>();
      const moving: string[] = [];
      for (const id of ids) {
        if (id.length === 0 || seen.has(id)) return false;
        seen.add(id);
        const entry = entries.get(id);
        if (entry === undefined || !sameOwner(entry.owner, from)) return false;
        if (entry.state !== "ready") return false;
        moving.push(id);
      }
      reassignOwner(moving, to);
      return true;
    },
    transferOwner(from, to) {
      return transferOwner(from, to);
    },
    holdsAll(owner, ids) {
      if (disposed) return false;
      return ids.every(id => {
        const entry = entries.get(id);
        return entry !== undefined && sameOwner(entry.owner, owner);
      });
    },
    recoverToDraft(failed, destination, finalIds, mode) {
      if (disposed) return undefined;
      const seen = new Set<string>();
      const moving: string[] = [];
      for (const id of finalIds) {
        if (id.length === 0 || seen.has(id)) return undefined;
        seen.add(id);
        const entry = entries.get(id);
        if (entry === undefined || entry.state !== "ready") return undefined;
        if (sameOwner(entry.owner, destination)) continue;
        if (!sameOwner(entry.owner, failed)) return undefined;
        moving.push(id);
      }
      // An append must respect the per-chat caps — a destination
      // that would end past 20 chips or 20 MiB refuses whole and the item
      // stays recoverable, instead of becoming an un-sendable draft. A replace
      // releases the destination's own entries, so only finalIds count.
      const merged = new Map<string, AttachmentDraft>();
      if (mode !== "replace") {
        for (const draft of readyDrafts(destination)) merged.set(draft.id, draft);
      }
      for (const id of finalIds) {
        const entry = entries.get(id);
        if (entry?.draft !== undefined) merged.set(entry.draft.id, entry.draft);
      }
      if (merged.size > MAX_ATTACHMENTS_PER_CHAT) return undefined;
      if (heldByteTotal([...merged.values()]) > MAX_CLIENT_FILE_TOTAL_BYTES) return undefined;
      // Validate-then-move: the loop above is the only refusal point.
      reassignOwner(moving, destination);
      if (mode === "replace") {
        dropEntriesWhere((entry, id) => sameOwner(entry.owner, destination) && !seen.has(id));
      }
      return moving;
    },
    retainDrafts(tabId, chatId, recordId) {
      return transferOwner({ kind: "draft", tabId, chatId }, { kind: "retained", tabId, recordId }).length;
    },
    rebindRetained(tabId, recordId, draftChatId) {
      return transferOwner({ kind: "retained", tabId, recordId }, { kind: "draft", tabId, chatId: draftChatId }).length;
    },
    releaseTab(tabId) {
      if (disposed) return;
      dropEntriesWhere((entry) => entry.owner.kind === "draft" || entry.owner.kind === "retained"
        ? entry.owner.tabId === tabId
        : false);
    },
    retireChat(chatId) {
      if (disposed) return;
      dropEntriesWhere((entry) => entry.owner.kind === "draft" && entry.owner.chatId === chatId);
    },
    releaseOwner(owner) {
      if (disposed) return;
      dropEntriesWhere((entry) => sameOwner(entry.owner, owner));
    },
    ownerOf(id) {
      if (disposed) return undefined;
      const entry = entries.get(id);
      if (entry === undefined) return undefined;
      const owner = entry.owner;
      switch (owner.kind) {
        case "draft":
          return { kind: "draft", tabId: owner.tabId, chatId: owner.chatId };
        case "submission":
          return { kind: "submission", chatId: owner.chatId, actionId: owner.actionId };
        case "failed":
          return { kind: "failed", chatId: owner.chatId, actionId: owner.actionId };
        case "retained":
          return { kind: "retained", tabId: owner.tabId, recordId: owner.recordId };
      }
    },
    size() {
      return disposed ? 0 : entries.size;
    },
    dispose() {
      disposed = true;
      entries.clear();
      listeners.clear();
    },
  };
}
