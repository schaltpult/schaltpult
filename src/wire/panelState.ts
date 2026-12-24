// Explicit host presentation state. The visible flow is a
// discriminated fact SEPARATE from registry focus — the registry stays the
// focused-chat/aggregate authority and the panel derives handle/cwd/crashed
// facts from it instead of mirroring them. Per-chat presentation records
// (draft/anchor/title/unread/snapshot-rev/load-display) are grouped here so
// retirement drops them together.

import type { PanelViewName } from "./intentValidator.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";

// --- Visible flow -----------------------------------------------------------

/** A temporary workflow covering the view while the covered chat keeps
 * registry focus and keeps running (consent) or owns the overlay (catalog). */
export type CoverFlow =
  | { t: "consent"; pendingChatId: string; coveredChatId: string }
  | { t: "select-agent"; coveredChatId: string };

export type VisibleFlow =
  | { t: "welcome" }
  | { t: "add-form" }
  | { t: "transitioning" }
  | { t: "show-chat"; chatId: string }
  /** The restricted child Chat view — the ROOT chatId stays
   * the owning connection; childId names the displayed child transcript. */
  | { t: "show-child"; chatId: string; childId: string }
  | CoverFlow;

export type PanelFlowState = { epoch: number; flow: VisibleFlow };

export const initialPanelFlow: PanelFlowState = {
  epoch: 0,
  flow: { t: "welcome" },
};

export type FlowTransition =
  | { t: "show-chat"; chatId: string }
  | { t: "show-child"; chatId: string; childId: string }
  | { t: "welcome" }
  | { t: "add-form" }
  | { t: "transitioning" }
  | { t: "cover-consent"; pendingChatId: string; coveredChatId: string }
  | { t: "cover-select-agent"; coveredChatId: string }
  /** Dismiss a cover: restore the covered chat's show-chat view. Ignored when
   * no cover is up or the cover has no covered chat (nothing to restore). */
  | { t: "dismiss-cover" };

export type TransitionOutcome =
  | { status: "applied"; state: PanelFlowState }
  | { status: "ignored"; reason: "stale-epoch" | "not-covered" };

/** Pure transition: applied transitions bump the epoch (a newer host
 * transition invalidates stale continuations); `expectEpoch` pins a
 * continuation to the epoch it started at — an old epoch can never select a
 * new flow. Ignored transitions have NO effects (state returned unchanged). */
export function applyFlowTransition(
  state: PanelFlowState,
  transition: FlowTransition,
  options?: { expectEpoch?: number },
): TransitionOutcome {
  if (options?.expectEpoch !== undefined && options.expectEpoch !== state.epoch) {
    return { status: "ignored", reason: "stale-epoch" };
  }
  if (transition.t === "dismiss-cover") {
    const covered =
      state.flow.t === "consent" || state.flow.t === "select-agent"
        ? state.flow.coveredChatId
        : "";
    if (covered === "") return { status: "ignored", reason: "not-covered" };
    return {
      status: "applied",
      state: { epoch: state.epoch + 1, flow: { t: "show-chat", chatId: covered } },
    };
  }
  const flow: VisibleFlow =
    transition.t === "cover-consent"
      ? {
          t: "consent",
          pendingChatId: transition.pendingChatId,
          coveredChatId: transition.coveredChatId,
        }
      : transition.t === "cover-select-agent"
        ? { t: "select-agent", coveredChatId: transition.coveredChatId }
        : transition;
  return { status: "applied", state: { epoch: state.epoch + 1, flow } };
}

/** Map the flow onto the validator's view/chatId pair. */
export function visibleViewOf(flow: VisibleFlow): {
  view: PanelViewName;
  chatId: string;
} {
  switch (flow.t) {
    case "welcome":
      return { view: "welcome", chatId: "" };
    case "add-form":
      return { view: "add-form", chatId: "" };
    case "transitioning":
      return { view: "transitioning", chatId: "" };
    case "show-chat":
      return { view: "show-chat", chatId: flow.chatId };
    case "show-child":
      // A DISTINCT PanelViewName carrying the ROOT chatId —
      // send-family view gates reject it; connection-wide gates keyed on the
      // owning root chatId keep working.
      return { view: "show-child", chatId: flow.chatId };
    case "consent":
      return { view: "consent", chatId: flow.pendingChatId };
    case "select-agent":
      return { view: "select-agent", chatId: flow.coveredChatId };
  }
}

/** The displayed transcript a hidden→visible reveal should
 * scroll — only a genuine transition onto a chat/child view has a target. */
export function revealTargetOf(
  flow: VisibleFlow,
  transitioned: boolean,
): { chatId: string; childId?: string } | null {
  if (!transitioned) return null;
  switch (flow.t) {
    case "show-chat":
      return { chatId: flow.chatId };
    case "show-child":
      // The root chatId is the scope key; childId names the displayed child.
      return { chatId: flow.chatId, childId: flow.childId };
    default:
      return null;
  }
}

// --- Grouped per-chat presentation records -----------------------------------

export type ChatAnchor = { anchorItemId?: string; pinned: boolean };

type ChatDisplay = {
  /** Composer text; "" = no draft (close guard treats only non-empty). */
  draft: string;
  draftRevision: number;
  /** The chat's attachment drafts — same per-chat record as
   * the text draft; cleared only on accepted send. */
  attachments: AttachmentDraft[];
  anchor: ChatAnchor;
  /** Custom title; host-lifetime only. */
  title?: string;
  /** Presence = unread; value = first unseen item id (scroll slot). */
  unread?: string | null;
  /** Load/resume overlay label; presence of the key = overlay up. */
  loadLabel?: string;
};

export type ChatDisplayStore = {
  draftOf(chatId: string): string;
  draftRevisionOf(chatId: string): number;
  setDraft(chatId: string, text: string): void;
  attachmentsOf(chatId: string): readonly AttachmentDraft[];
  setAttachments(chatId: string, attachments: readonly AttachmentDraft[]): void;
  anchorOf(chatId: string): ChatAnchor;
  setAnchor(chatId: string, anchor: ChatAnchor): void;
  titleOf(chatId: string): string | undefined;
  setTitle(chatId: string, title: string | undefined): void;
  hasUnread(chatId: string): boolean;
  /** Keep the FIRST unseen id; false when already flagged. */
  flagUnread(chatId: string, firstItemId: string | null): boolean;
  /** Clears the unread flag and reports it: `cleared` distinguishes "cleared,
   * no anchor item" from "nothing was cleared"; `firstItemId` is the
   * first-unseen slot for the replay snapshot (null when none). */
  clearUnread(chatId: string): { cleared: boolean; firstItemId: string | null };
  isLoading(chatId: string): boolean;
  loadLabelOf(chatId: string): string | null;
  setLoading(chatId: string, up: boolean, label?: string): void;
  /** Retained composer characters across every chat record. */
  retainedDraftChars(): number;
  /** Close/reconnect/removal: drop the chat's whole presentation record. */
  retire(chatId: string): void;
};

/** `onDraft` hears every draft that a view sets. */
export function createChatDisplayStore(onDraft?: (chatId: string, text: string) => void): ChatDisplayStore {
  const records = new Map<string, ChatDisplay>();
  const record = (chatId: string): ChatDisplay => {
    let r = records.get(chatId);
    if (r === undefined) {
      r = { draft: "", draftRevision: 0, anchor: { pinned: false }, attachments: [] };
      records.set(chatId, r);
    }
    return r;
  };
  return {
    draftOf(chatId) {
      return records.get(chatId)?.draft ?? "";
    },
    draftRevisionOf(chatId) {
      return records.get(chatId)?.draftRevision ?? 0;
    },
    setDraft(chatId, text) {
      const r = record(chatId);
      r.draft = text;
      r.draftRevision++;
      onDraft?.(chatId, text);
    },
    attachmentsOf(chatId) {
      return [...(records.get(chatId)?.attachments ?? [])];
    },
    setAttachments(chatId, attachments) {
      record(chatId).attachments = [...attachments];
    },
    anchorOf(chatId) {
      return { ...(records.get(chatId)?.anchor ?? { pinned: false }) };
    },
    setAnchor(chatId, anchor) {
      record(chatId).anchor = { ...anchor };
    },
    titleOf(chatId) {
      return records.get(chatId)?.title;
    },
    setTitle(chatId, title) {
      if (title === undefined) delete record(chatId).title;
      else record(chatId).title = title;
    },
    hasUnread(chatId) {
      return records.get(chatId)?.unread !== undefined;
    },
    flagUnread(chatId, firstItemId) {
      const r = records.get(chatId);
      if (r?.unread !== undefined) return false;
      record(chatId).unread = firstItemId;
      return true;
    },
    clearUnread(chatId) {
      const r = records.get(chatId);
      if (r === undefined || r.unread === undefined) return { cleared: false, firstItemId: null };
      const firstItemId = r.unread ?? null;
      delete r.unread;
      return { cleared: true, firstItemId };
    },
    isLoading(chatId) {
      return records.get(chatId)?.loadLabel !== undefined;
    },
    loadLabelOf(chatId) {
      return records.get(chatId)?.loadLabel ?? null;
    },
    setLoading(chatId, up, label) {
      if (up) record(chatId).loadLabel = label ?? record(chatId).loadLabel ?? "";
      else if (records.get(chatId) !== undefined) delete records.get(chatId)!.loadLabel;
    },
    retainedDraftChars() {
      let total = 0;
      for (const r of records.values()) total += r.draft.length;
      return total;
    },
    retire(chatId) {
      records.delete(chatId);
    },
  };
}
