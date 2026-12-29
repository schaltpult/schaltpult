// The browser's child-scoped revision handoff. Pure
// arithmetic — no DOM, storage, transport or timer — so the children keep
// their own revision spaces while the shared renderer stays the single sink.
//
// A child snapshot installs the base; a child op applies only the next
// revision; a duplicate is dropped and one gap asks the caller for a silent
// re-presentation of the same child until a new snapshot arrives. Root frames
// pass through untouched, and a foreign child never touches the displayed
// child's base.

import { createRevisionTracker, type RevisionTracker } from "./resumeInstall.js";
import { chatChildKey } from "../util/chatChildKey.js";

export type ChildTarget = { chatId: string; childId: string };

/** An inbound host frame; every field is read structurally (never trusted). */
type ChildFrameMessage = Record<string, unknown>;

/** `forward` = hand to the renderer, `drop` = ignore, `gap` = ask for one
 * re-presentation, `root` = the existing root path owns the frame. */
type ChildFrameVerdict = "forward" | "drop" | "gap" | "root";

export type ChildFrameClassifier = {
  classify(displayed: ChildTarget | undefined, message: ChildFrameMessage): ChildFrameVerdict;
  forget(target: ChildTarget): void;
};

/** The composite revision key: the same numeric rev in two children never
 * shares a base, and neither do two chats. */
export function childKey(chatId: string, childId: string): string {
  return chatChildKey(chatId, childId);
}

export function createChildFrameClassifier(tracker: RevisionTracker = createRevisionTracker()): ChildFrameClassifier {
  // Keys whose gap was already reported — a second non-consecutive op stays
  // silent until a snapshot re-installs the base (one request per gap).
  const gapped = new Set<string>();
  return {
    classify(displayed, message) {
      const childId = message.childId;
      // A root frame keeps the existing root handoff untouched.
      if (typeof childId !== "string") return "root";
      if (displayed === undefined) return "drop";
      const chatId = message.chatId;
      if (typeof chatId !== "string" || chatId !== displayed.chatId || childId !== displayed.childId) return "drop";
      const key = childKey(chatId, childId);
      const rev = message.rev;
      if (typeof rev !== "number") return "drop";
      if (message.t === "snapshot") {
        tracker.installed(key, rev);
        gapped.delete(key);
        return "forward";
      }
      if (message.t !== "op") return "drop";
      if (gapped.has(key)) return "drop";
      const verdict = tracker.classify(key, rev);
      if (verdict === "gap") {
        gapped.add(key);
        return "gap";
      }
      return verdict === "apply" ? "forward" : "drop";
    },
    forget(target) {
      const key = childKey(target.chatId, target.childId);
      tracker.forget(key);
      gapped.delete(key);
    },
  };
}

export function classifyChildFrame(
  classifier: ChildFrameClassifier,
  displayed: ChildTarget | undefined,
  message: ChildFrameMessage,
): ChildFrameVerdict {
  return classifier.classify(displayed, message);
}
