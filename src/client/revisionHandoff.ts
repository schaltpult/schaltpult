// Q-7: the per-root and per-child revision handoff out of `openSocket`'s
// message handler, as a pure core: no DOM, no transport. `accept` decides what
// the pipeline does with a snapshot or op frame; the caller performs the one
// silent resync request a `resync` verdict carries. The moved bodies are the
// pre-move text; the frame is read as the open record the old chain also used,
// and `return;` became a verdict.
//
// Root and child frames keep their own revision spaces. A root base snapshot
// establishes the revision; a root op applies only the next one. A duplicate is
// dropped, and a gap is never forwarded: it asks for one silent resync per gap
// (a second gap frame is dropped until a snapshot re-installs the base).

import type { ClientCommand } from "../wire/clientCommands.js";
import { childKey, classifyChildFrame, type ChildFrameClassifier } from "./childFrames.js";
import type { RevisionTracker } from "./resumeInstall.js";

/** The presented (chat, child) pair the handoff is tracked for. */
type HandoffPosition = {
  readonly chatId: string | undefined;
  readonly childId: string | undefined;
};

type HandoffVerdict =
  | { readonly kind: "forward" }
  | { readonly kind: "drop" }
  /** Drop the frame and post `request` once for this gap. */
  | { readonly kind: "resync"; readonly request: ClientCommand };

export type RevisionHandoff = {
  accept(record: Record<string, unknown>, current: HandoffPosition): HandoffVerdict;
  /** The displayed child's base is gone; its next gap may ask again. */
  forgetChildResync(key: string): void;
};

const FORWARD: HandoffVerdict = { kind: "forward" };
const DROP: HandoffVerdict = { kind: "drop" };

export type RevisionHandoffDeps = {
  readonly revisions: RevisionTracker;
  readonly childFrames: ChildFrameClassifier;
};

export function createRevisionHandoff(deps: RevisionHandoffDeps): RevisionHandoff {
  const { revisions, childFrames } = deps;
  /** Roots with a silent resync outstanding for the current gap. */
  const resyncRequested = new Set<string>();
  /** Children with a silent re-present outstanding for the current gap. */
  const childResyncRequested = new Set<string>();

  function accept(record: Record<string, unknown>, current: HandoffPosition): HandoffVerdict {
    // The per-root revision handoff, tracked for the root
    // this tab presents. A root base establishes the revision; a root op
    // applies only the next one. A duplicate is dropped, and a gap is
    // never forwarded — it asks for one silent resync per gap instead of
    // replaying any user action.
    if ((record.t === "snapshot" || record.t === "op") && record.childId === undefined) {
      const chatId = record.chatId;
      const revision = record.rev;
      if (typeof chatId === "string" && chatId === current.chatId && typeof revision === "number") {
        if (record.t === "snapshot") {
          revisions.installed(chatId, revision);
          resyncRequested.delete(chatId);
        } else {
          const verdict = revisions.classify(chatId, revision);
          if (verdict === "drop") return DROP;
          if (verdict === "gap") {
            if (!resyncRequested.has(chatId)) {
              resyncRequested.add(chatId);
              return { kind: "resync", request: { command: "chat/resync", chatId } };
            }
            return DROP;
          }
        }
      }
    }
    // The displayed child applies
    // ops only in its own revision space. A gap asks for one silent local
    // re-presentation of the SAME child — never a replay, never an ACP call.
    // Root frames keep the handoff above untouched.
    if ((record.t === "snapshot" || record.t === "op") && typeof record.childId === "string") {
      const chatId = record.chatId;
      const displayed = typeof chatId === "string" && chatId === current.chatId && current.childId !== undefined
        ? { chatId, childId: current.childId }
        : undefined;
      const verdict = classifyChildFrame(childFrames, displayed, record);
      if (verdict === "drop") return DROP;
      if (verdict === "gap") {
        if (displayed !== undefined) {
          const key = childKey(displayed.chatId, displayed.childId);
          if (!childResyncRequested.has(key)) {
            childResyncRequested.add(key);
            return { kind: "resync", request: { command: "child/select", chatId: displayed.chatId, childId: displayed.childId } };
          }
        }
        return DROP;
      }
      if (verdict === "forward" && displayed !== undefined) {
        childResyncRequested.delete(childKey(displayed.chatId, displayed.childId));
      }
    }
    return FORWARD;
  }

  return { accept, forgetChildResync: key => { childResyncRequested.delete(key); } };
}
