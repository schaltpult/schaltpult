// Browser-safe wire contract: queue, receipt, failed-work, file and tab
// frames (the browser app's runtime state). Type-only — no runtime imports.

import type { FilesEntryView, FilesRefusal } from "../../files/contract.js";

/** Explicit submission mode; queue is the default. */
export type SubmissionMode = "queue" | "send-now";

/** The wire-safe queued-prompt row (full text never crosses). `state` marks
 * a handoff row (`delivering`/`sent`), a send-now row (`next`) or a row with a
 * time of its own (`scheduled`); absent for every queued FIFO row. */
export type QueuedPromptView = {
  id: string;
  preview: string;
  /** True when `preview` is a prefix of the host-only full text. */
  truncated: boolean;
  attachments: number;
  state?: "delivering" | "sent" | "next" | "scheduled";
  /** The delivering row may be cancelled while the agent still holds it. */
  cancelable?: true;
  /** The message had this many attachments before a restart; only the text came back. */
  missingAttachments?: number;
  /** `scheduled` only: the instant (epoch ms) at which the host sends it. */
  sendAt?: number;
  /** `scheduled` only: why the host does not send it by itself any more. */
  held?: ScheduledHold;
};

/** `late`: the time passed while the host could not send. `restart`: it came back after one. */
export type ScheduledHold = "late" | "restart";

/** The agent stopped at a usage limit, and the host offers to go on later. */
export type UsageLimitView = {
  /** Its name, when the agent said which limit it is. */
  name?: string;
  /** When the limit resets (epoch ms); absent when the agent did not say. */
  resetsAt?: number;
  /** When the host would send the message; absent: the user has to choose. */
  continueAt?: number;
};

/** The chat goes on after a usage limit without being asked: when the limit
 * resets within a day, or after any one. */
export type AutoContinue = "short" | "any";

/** Host-owned cause of the last membership change. */
export type QueuedPromptDelta =
  | "enqueued"
  | "delivered"
  | "removed"
  | "next-removed"
  | "cleared"
  | "discarded"
  | "failed"
  | "uncertain"
  | "paused"
  | "resumed"
  | "scheduled"
  | "schedule-changed"
  | "schedule-late"
  | "schedule-removed";

/** One failed server-side delete: the path and the reason. */
export type AppResetFailure = { path: string; reason: string };

/** One receipt's presence-only wire shape — identity, the
 * settled outcome and (for a definite failure) host-fixed reason copy. */
export type ReceiptFrameView = {
  actionId: string;
  chatId: string;
  outcome: "accepted" | "sent" | "failed" | "uncertain";
  reason?: string;
};

/** One rejected-work slot row, numbered per chat. */
export type RejectedRowView = { chatId: string; actionId: string; sequence: number; count: number };

/** One chat-owned failed-work row. Wire-safe: the
 * minted item id, never the action owner identity; full text stays on the
 * chat's presented tail because recovery needs the complete payload. */
export type FailedWorkRowView = {
  itemId: string;
  sequence: number;
  text: string;
  attachments: readonly { id: string; name: string; kind: string; size?: number }[];
  outcome: "failed" | "uncertain";
  reason?: string;
  /** Present (true only) when some attachment has no held handle under
   * the item's failed owner. The row keeps its bytes until an explicit
   * Discard; this flag only drives the unavailable sentence. */
  bytesUnavailable?: true;
};

export type ConfigFrames =
  | {
      t: "chat-attachments";
      chatId: string;
      supported: boolean | null;
      attachments: {
        id: string;
        name: string;
        size?: number;
        pending?: boolean;
        error?: string;
        /** Image-kind chip glyph marker only — never bytes or mime. */
        image?: boolean;
        /** A copied/unavailable chip's host state. Absent = ready. */
        state?: "pending" | "unavailable";
        /** Copy = pending on this copy; snapshot = bytes are gone;
         * Restart = old-runtime handle after a server restart. */
        reason?: "copy" | "snapshot" | "restart";
      }[];
      /** True while any image-kind draft sits on a
       * promptImage=false connection — drives the persistent sr-only note. */
      imageUnsupported?: boolean;
    }
  /** The source's one-use duplicate ticket. Never a
   * credential — the receipt is the only thing the browser stores. */
  | { t: "tab/clone-ticket"; ticket: string; expiresAt: number }
  /** The source's mint/consume outcome (no ticket value). */
  | { t: "tab/clone-result"; outcome: "cloned" | "failed"; reason?: string }
  /** An unconsumed ticket expired; source only, no value. */
  | { t: "tab/clone-expired" }
  /** The consuming connection's explicit refusal. */
  | { t: "tab/clone-refused"; reason: "used" | "expired" | "foreign" }
  /** The consuming connection is bound to the ticket's project. */
  | { t: "tab/cloned"; projectId: string; canonicalDir: string }
  /** The resume handshake answer — exactly one per project
   * bind. `token` names this tab's server-owned context; it is never a
   * credential and never logged. `reason` explains a fresh replacement. */
  | { t: "tab/resume"; status: "resumed" | "fresh"; token: string; reason?: "unknown" | "duplicate" | "evicted" }
  /** A newer same-tab connection took over this tab context.
   * Terminal and content-free: no token, tab, chat, draft or receipt of the
   * new connection. The socket stays open; every later frame and command is
   * fenced. */
  | { t: "tab/superseded" }
  /** The tab-owned facts of a resume installed in place for
   * an already-mounted chat — this context's draft, its revision and the saved
   * viewport. Never another context's text. */
  | {
      t: "tab/restore";
      chatId: string;
      draft?: string;
      draftRevision: number;
      anchorItemId?: string;
      pinned?: boolean;
    }
  /** The requested root is no longer live, so no fresh snapshot
   * pair exists. Silent except for this one frame — never a replay. */
  | { t: "resync-failed"; chatId: string }
  /** The root this tab had selected ended while it was away.
   * Carries only the identity and the shared title — no successor is chosen. */
  | { t: "tab/ended"; chatId: string; title: string }
  /** Stop surface; carries the truthful count of still-queued
   * rows captured before retirement and whether the chat kept failed work. */
  | {
      t: "stop/stopped";
      chatId: string;
      recordId: string | null;
      draft: { kind: "present" | "absent" };
      clearedQueued?: number;
      clearedNext?: number;
      failedWork?: boolean;
    }
  /** Another tab's stop; carries the same stop facts. */
  | { t: "stop/ended"; chatId: string; clearedQueued?: number; clearedNext?: number; failedWork?: boolean }
  /** One submission's receipt. Presence only — never the
   * text, a descriptor or a draft. `accepted` follows every fresh acceptance;
   * exactly one settled outcome follows it. `reason` is host-fixed copy for a
   * definite failure, `restored` says whether the host put the text back. */
  | {
      t: "receipt";
      chatId: string;
      actionId: string;
      outcome: "accepted" | "sent" | "failed" | "uncertain";
      reason?: string;
      restored?: boolean;
      /** This settle has a chat-owned failed-work row. */
      failedWork?: true;
    }
  /** This tab context's unacknowledged receipts across
   * every chat plus the rejected-work rows. Pushed once after a resume tail
   * and empty when nothing is outstanding. */
  | {
      t: "receipts";
      receipts: readonly ReceiptFrameView[];
      rejected: readonly RejectedRowView[];
    }
  /** No receipt of this owner exists for the id — the answer
   * for an unknown, foreign or evicted id, so an id is never a credential. */
  | { t: "receipt-absent"; chatId: string; actionId: string }
  /** A rejected row was restored into this connection's
   * composer. The text crosses to the originating connection only. */
  | { t: "receipt-restored"; chatId: string; actionId: string; text: string }
  /** The restore changed nothing. */
  | {
      t: "receipt-restore-refused";
      chatId: string;
      actionId: string;
      reason: "draft-newer" | "not-presented" | "origin-ended";
    }
  /** The queued-prompt set for the named chat (full-state
   * push, `t:"interactions"` precedent). Bounded preview DTOs only — the
   * full text stays host-side; reload/`session/load` determinism comes from
   * the presentChat-tail replay of this same push. */
  | {
      t: "queued-prompts";
      chatId: string;
      count: number;
      /** `state` marks the row handing off to delivery;
       *  V9 (D6a): `sent` = the v2 request is out, insertion not yet observed. */
      items: QueuedPromptView[];
      /** Cause of the last membership change (host truth —
       * the renderer announces from this, not a delta heuristic). */
      lastDelta?: QueuedPromptDelta;
      /** The FIFO is paused after a user Stop (rows wait until resumed/cleared). */
      paused?: true;
      /** The agent stopped at a usage limit; answered by `chat/limit-continue` or `chat/limit-dismiss`. */
      limit?: UsageLimitView;
      /** Absent: the user is asked after a usage limit. Set by `chat/limit-auto`. */
      autoContinue?: AutoContinue;
      /** A live membership change push (absent on a snapshot tail). */
      live?: true;
      /** Host fact: the Send now control is offered (live v2 connection and busy for send). */
      sendNowOffered?: boolean;
      /** Host fact: Enter's busy-send mode is send-now while the control is offered. */
      sendNowDefault?: boolean;
    }
  /** Connection-scoped answer to `chat/queue-show`; never broadcast. */
  | ({
      t: "queued-prompt-text";
      chatId: string;
      id: string;
    } & (
      | { status: "present"; text: string }
      | { status: "absent" }
    ))
  /** Connection-scoped answer to `chat/list-files`: one directory below the
   * chat's own, for completing a path. Empty when it cannot be listed. */
  | { t: "chat-files"; chatId: string; path: string; entries: readonly FilesEntryView[] }
  /** Shell-local acceptance answer for this connection's
   * pending send. Never host-posted; the browser delivers it directly. */
  | { t: "submission-state"; chatId: string; state: "accepted" | "refused" | "unconfirmed" }
  /** The shell marks host-refused handles on this tab's
   * displayed chips. Local only — the ids came from this connection's command. */
  | { t: "attachments-unavailable"; chatId: string; ids: string[]; reason: "restart" | "snapshot" }
  /** The shell placed recovered failed text in
   * this tab's composer; no host round-trip and no `chat/draft`. */
  | { t: "draft-recovered"; chatId: string; text: string; source?: "restore" | "recovery" | "continue" }
  /** The chat-owned failed rows, chat-scoped. A
   * snapshot tail omits `live`/`inserted`; a live push sets `live`, and a
   * direct-send settle names its one inserted row so the renderer announces
   * exactly once. */
  | {
      t: "failed-work";
      chatId: string;
      rows: FailedWorkRowView[];
      live?: true;
      inserted?: { itemId: string; outcome: "failed" | "uncertain"; via: "queued" | "direct" };
      /** Present only when Retry is host-gated open for this chat. */
      retry?: true;
    }
  /** Exactly one answer to an accepted
   * recovery/discard/lookup, sent only to the acting connection. `text` rides
   * only a successful recovery; the destination is always this connection's
   * own draft or retained slot. */
  | {
      t: "failed-work-outcome";
      chatId: string;
      recoveryId: string;
      kind: "recovered" | "discarded" | "retried" | "pending" | "conflict" | "failed" | "unknown" | "refused";
      itemId?: string;
      destination?: "draft" | "retained";
      recordId?: string;
      text?: string;
      resolution?: "direct" | "replace" | "append";
      destinationRevision?: number;
      reason?: string;
    }
  /** A host refusal of `chat/send` reaches the acting
   * connection only; nothing was queued and no draft was consumed.
   * `ids` echoes only the bounded handle strings this
   * connection just sent — never a path, name or byte. */
  | { t: "submission-refused"; chatId: string; actionId: string; reason: string; ids?: string[] }
  /** The browser host refused a file-manager URI paste or an attachment handle.
   * Carries a bounded chat id and a reason code only — never a uri, file
   * name, path or log line. The sentence travels as a host field message (4F);
   * `ids` names the chips this tab marks, the same bounded echo as above. */
  | { t: "attachment-refused"; chatId: string; reason: "uri-only" | "old-runtime" | "unavailable"; ids?: string[] }
  /** 53: one directory listing; every path is project-relative and
   * "/" separated. Entries are display rows only; every open re-checks. */
  | { t: "files/listing"; projectId: string; path: string; entries: FilesEntryView[] }
  /** 53: one whole contained file. `text` is inert (textContent only). */
  | { t: "files/content"; projectId: string; path: string; text: string; lineCount: number }
  /** 53: a typed refusal; a reason code, never a message or absolute path. */
  | { t: "files/refused"; projectId: string; request: "list" | "read"; path?: string; reason: FilesRefusal }
  /** 53: a stored transcript location resolved host-side to a
   * project-relative path. The client opens the region and issues files/read. */
  | { t: "files/open"; projectId: string; path: string; line?: number }
  /** Reset-all finished on the server: every tab clears its browser keys and
   * waits for the restarted server. `initiator` is true for the tab that sent
   * the intent (it shows the failures in a blocking dialog). `runtime` is the
   * dying process's tag (RUNTIME_TAG_HEADER); the restarted server differs. */
  | { t: "app/reset-done"; ok: boolean; failures: AppResetFailure[]; initiator: boolean; runtime?: string }
  /** A reset-all intent was refused; no mutation. Other frames during a reset are dropped silently. */
  | { t: "app/reset-refused"; reason: string }
  /** An option RPC failed — the panel rolls back via state replay; the
   * sentence travels as a field-scoped host message (4B), never a global modal. */
  | { t: "option-error"; chatId: string; optionName: string; reason: string };
