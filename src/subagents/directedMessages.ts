// Directed inter-session messages as transcript entries.
// One store per ENCLOSING session (root or child node) — entries keyed by
// messageId within that transcript, so equal ids across transcripts can never
// link. Identity/references change only through whole-message upserts; chunks
// append content and never touch identity. Labels are host-computed
// presentation strings; content flows through the owning
// reducer's render path. Receiving NEVER forwards, prompts, or queues — this
// module has no path to prompting or queue-insertion surfaces (asserted by
// test/subagents/directedMessages.test.ts source scan).

import type { ContentBlockView, SessionMessageChunkOps, SessionMessageOps } from "../protocol/subagentWire.js";
import type { Patch } from "../protocol/normalized.js";
import type { DirectedMessageItem } from "../timeline/types.js";
import type { DirectedDiagnosticKind } from "./diagnostic.js";

type LinkState = DirectedMessageItem["references"]["state"];

/** Host label for the root session as a directed-message
 * participant — matches the child-view breadcrumb label precedent. Defined
 * once here; both store owners (root aggregate, child nodes) import it. */
export const ROOT_CONVERSATION_LABEL = "Root conversation";

/** Host-computed explanatory titles for the non-linkable link
 * states — consumed verbatim by the renderer as the inert label's title. */
export const DIRECTED_LINK_TITLES = {
  none: "This message is not linked to another conversation.",
  unlinked: "The message references do not establish a link to another conversation.",
  disabled: "The other conversation is not available on this connection.",
} as const;

export type DirectedMessagePorts = {
  /** The owning timeline reducer's directed-item entry point. */
  applyItem(item: DirectedMessageItem): unknown;
  /** Host-computed next item id. */
  nextId(): string;
  /** Render markdown exactly like agent content (same pipeline). */
  render(text: string): string;
  /** Diagnostics: host-written messages only. */
  diagnostic(kind: DirectedDiagnosticKind, message: string): void;
  /** The router's known-participant set for THIS root connection only. */
  isKnownParticipant(sessionId: string): boolean;
  /** Roster display-name chain for a participant (association title →
   * own title → `Subagent N`), resolved by the owner through the router.
   * OPTIONAL — absent or returning undefined falls back to the raw session
   * id. NOTE: labels refresh only on the next chunk/upsert for that
   * messageId; there is no roster-change recompute pass (accepted
   * trade-off). */
  displayNameOf?(sessionId: string): string | undefined;
};

function patchTo<T>(patch: Patch<T>, current: T | undefined): { value: T | undefined; changed: boolean } {
  if (patch.kind === "keep") return { value: current, changed: false };
  if (patch.kind === "clear") return { value: undefined, changed: true };
  return { value: patch.value, changed: true };
}

/** Block projection: text blocks contribute their text verbatim;
 * every other block contributes exactly one discriminator-only label carrying
 * no payload. `{type:"text"}` without a string `text` is not
 * text-with-content, so it is labeled too. */
function projectBlock(block: ContentBlockView & Record<string, unknown>): string {
  if (block.type === "text" && typeof block.text === "string") return block.text;
  const type = typeof block.type === "string" && block.type !== "" ? block.type : "unknown";
  return `[Unsupported content: ${type}]`;
}

/** Compute the link state: linked only when references exist, are
 * not equal/conflicting, and every named participant is known on the same
 * root connection; equal references stay explicitly unlinked; unknown
 * participants (live traffic) disable the link. */
function linkStateOf(
  refs: { senderMessageId?: string; recipientMessageId?: string },
  participants: { sender?: string; recipient?: string },
  ports: DirectedMessagePorts,
): { state: LinkState } {
  const hasRefs = refs.senderMessageId !== undefined || refs.recipientMessageId !== undefined;
  if (!hasRefs) return { state: "none" };
  if (refs.senderMessageId !== undefined && refs.senderMessageId === refs.recipientMessageId) {
    return { state: "unlinked" }; // equal ids never establish a link
  }
  const named = [participants.sender, participants.recipient].filter((v): v is string => v !== undefined);
  if (named.some((id) => !ports.isKnownParticipant(id))) return { state: "disabled" };
  return { state: "linked" };
}

/** Host-computed label: To/From by direction against the enclosing
 * session; generic when unresolved. Missing identity is never human authorship. */
function labelOf(
  enclosingSessionId: string,
  participants: { sender?: string; recipient?: string },
  ports: DirectedMessagePorts,
): string {
  // The roster display name wins over the raw id when the port is
  // present and resolves; an unknown/unannounced participant still renders
  // as the raw id, never a fabricated roster name.
  const nameOf = (sessionId: string): string => ports.displayNameOf?.(sessionId) ?? sessionId;
  if (participants.sender === enclosingSessionId && participants.recipient !== undefined) {
    return `To ${nameOf(participants.recipient)}`;
  }
  if (participants.recipient === enclosingSessionId && participants.sender !== undefined) {
    return `From ${nameOf(participants.sender)}`;
  }
  if (participants.sender !== undefined || participants.recipient !== undefined) {
    return "Inter-session message";
  }
  return "Directed message";
}

export function createDirectedMessageStore(ports: DirectedMessagePorts) {
  // Keyed by messageId WITHIN this transcript only (equal ids across
  // transcripts are separate stores and never link).
  const entries = new Map<string, DirectedMessageItem>();

  function recomputeDerived(item: DirectedMessageItem, enclosingSessionId: string): DirectedMessageItem {
    const { state } = linkStateOf(item.references, item.participants, ports);
    // The link affordance is anchored on the enclosing session
    // being a participant — a child↔child exchange on this transcript has
    // no zero-RPC navigation target (the host handler no-ops), so it must
    // render the muted inert label, never a live button.
    const anchored =
      item.participants.sender === enclosingSessionId ||
      item.participants.recipient === enclosingSessionId;
    const linkable = state === "linked" && anchored;
    const linkTitle = linkable
      ? ""
      : anchored && state !== "linked" ? DIRECTED_LINK_TITLES[state] : DIRECTED_LINK_TITLES.unlinked;
    return {
      ...item,
      label: labelOf(enclosingSessionId, item.participants, ports),
      references: { ...item.references, state },
      link: { linkable, linkTitle },
      identity: item.participants.sender !== undefined || item.participants.recipient !== undefined ? "known" : "pending",
    };
  }

  function commit(item: DirectedMessageItem, enclosingSessionId: string): void {
    const derived = recomputeDerived(item, enclosingSessionId);
    entries.set(item.messageId, derived);
    ports.applyItem(derived);
  }

  return {
    restore(items: readonly import("../timeline/types.js").TimelineItem[]): void {
      entries.clear();
      for (const item of items) {
        if (item.type === "sessionMessage") entries.set(item.messageId, item);
      }
    },
    /** A chunk may create the entry in a pending-identity state and
     * appends its one content block; chunk fields NEVER touch identity.
     * Always reports a change: the block is appended to the transcript. */
    applyChunk(ops: SessionMessageChunkOps, enclosingSessionId: string): boolean {
      const existing = entries.get(ops.messageId);
      if (existing === undefined) {
        const content = projectBlock(ops.contentBlock);
        const item: DirectedMessageItem = {
          type: "sessionMessage",
          id: ports.nextId(),
          messageId: ops.messageId,
          participants: {},
          references: { state: "none" },
          content,
          html: ports.render(content),
          label: "Directed message",
          identity: "pending",
        };
        commit(item, enclosingSessionId);
        return true;
      }
      // Append to the accumulated content; identity fields untouched.
      const content = existing.content + projectBlock(ops.contentBlock);
      commit({ ...existing, content, html: ports.render(content) }, enclosingSessionId);
      return true;
    },

    /** Whole-message upsert — omitted preserves, null clears,
     * content:[] clears content, a concrete array replaces, later chunks
     * append after replacement; _meta replaces whole. Returns false when the
     * frame changes no field, so an identical re-delivery is not progress. */
    applyUpsert(ops: SessionMessageOps, enclosingSessionId: string): boolean {
      const existing = entries.get(ops.messageId);
      const base: DirectedMessageItem = existing ?? {
        type: "sessionMessage",
        id: ports.nextId(),
        messageId: ops.messageId,
        participants: {},
        references: { state: "none" },
        content: "",
        html: "",
        label: "Directed message",
        identity: "pending",
      };

      // --- Participant consistency (validate BEFORE mutation) ------
      const nextSender = patchTo(ops.senderSessionId, base.participants.sender).value;
      const nextRecipient = patchTo(ops.recipientSessionId, base.participants.recipient).value;
      if (nextSender !== undefined && nextRecipient !== undefined && nextSender === nextRecipient) {
        ports.diagnostic("inconsistent-participants", "session_message sender equals recipient");
      } else if (nextSender !== undefined && nextRecipient !== undefined &&
        nextSender !== enclosingSessionId && nextRecipient !== enclosingSessionId) {
        ports.diagnostic("inconsistent-participants", "session_message enclosing session matches neither known participant");
      }
      // Live messages naming unannounced participants: content retained under
      // the known enclosing transcript; the link is disabled.
      if (nextSender !== undefined && !ports.isKnownParticipant(nextSender)) {
        ports.diagnostic("unknown-participant", "session_message names an unannounced sender");
      }
      if (nextRecipient !== undefined && !ports.isKnownParticipant(nextRecipient)) {
        ports.diagnostic("unknown-participant", "session_message names an unannounced recipient");
      }

      // Evaluate each reference patch exactly once.
      const nextSenderRef = patchTo(ops.senderMessageId, base.references.senderMessageId).value;
      const nextRecipientRef = patchTo(ops.recipientMessageId, base.references.recipientMessageId).value;
      const item: DirectedMessageItem = {
        ...base,
        participants: { ...(nextSender !== undefined ? { sender: nextSender } : {}), ...(nextRecipient !== undefined ? { recipient: nextRecipient } : {}) },
        references: {
          ...(nextSenderRef !== undefined ? { senderMessageId: nextSenderRef } : {}),
          ...(nextRecipientRef !== undefined ? { recipientMessageId: nextRecipientRef } : {}),
          state: base.references.state,
        },
      };
      // Content patch: null/[] clears; concrete array replaces accumulated.
      if (ops.content.kind !== "keep") {
        const blocks = ops.content.kind === "clear" ? [] : ops.content.value;
        // Single-`\n` join for ALL multi-block content, text+text included
        // (UI-SPEC "Multi-block join").
        const content = blocks.map((b) => projectBlock(b)).join("\n");
        item.content = content;
        item.html = ports.render(content);
      }
      if (ops._meta.kind !== "keep") {
        item.meta = ops._meta.kind === "clear" ? undefined : ops._meta.value;
      }
      if (
        existing !== undefined &&
        existing.participants.sender === item.participants.sender &&
        existing.participants.recipient === item.participants.recipient &&
        existing.references.senderMessageId === item.references.senderMessageId &&
        existing.references.recipientMessageId === item.references.recipientMessageId &&
        existing.content === item.content &&
        JSON.stringify(existing.meta) === JSON.stringify(item.meta)
      ) {
        return false;
      }
      commit(item, enclosingSessionId);
      return true;
    },

    entries: () => entries,
  };
}

export type DirectedMessageStore = ReturnType<typeof createDirectedMessageStore>;
