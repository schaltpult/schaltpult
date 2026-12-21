// The explicit session-binding union, independent of
// connection lifecycle and turn state. "Ready connection" alone never
// authorizes session/new — only a provisional binding may lazy-create,
// and every blocked state names its recovery.

import { canReplay } from "../protocol/peer.js";

/** Why the binding exists — captured so an auth-required failure can retry
 * the SAME establishment operation and never replay an uncertain prompt. */
export type BindingIntent =
  | { kind: "first-send" }
  | { kind: "historical-open"; mode: "load" | "resume" }
  | { kind: "reconnect-restore" };

export type SessionBinding =
  | { state: "provisional"; intent: BindingIntent }
  | { state: "opening-existing"; sessionId: string; intent: BindingIntent }
  | { state: "established"; sessionId: string; intent: BindingIntent }
  | { state: "restoration-required"; sessionId: string; intent: BindingIntent; transcript: "retain" | "replace" }
  /** A load/resume failed auth-required — the establishment
   * intent is RETAINED so authentication retries the original read-only
   * operation; the session id stays bound for terminal replacement restore. */
  | { state: "auth-required"; sessionId?: string; intent: BindingIntent }
  | { state: "failed-open"; sessionId?: string; reason: "unsupported" | "gone" | "error" | "cancelled"; intent: BindingIntent };

export const provisionalBinding = (intent: BindingIntent = { kind: "first-send" }): SessionBinding =>
  ({ state: "provisional", intent });

/** Restoration plan computed from the CURRENT connection's capability
 * record — never a cache, never a sibling's advertisement. */
export type RestorationPlan =
  | { action: "resume"; sessionId: string }
  | { action: "load"; sessionId: string; transcript: "replace" }
  | { action: "none"; reason: "unsupported" };

export function planRestoration(
  caps: { sessionResume: boolean; loadSession: boolean },
  sessionId: string,
  /** v2: resume + replayFrom is the only replay path, so a reconnect asks for
   * the transcript instead of the quiet reattach. v1 keeps its preference. */
  preferReplay = false,
): RestorationPlan {
  // Resume is preferred while the transcript is retained — no replay,
  // no duplication; load-only restoration stages a replacement replay.
  if (preferReplay && canReplay(caps)) return { action: "load", sessionId, transcript: "replace" };
  if (caps.sessionResume) return { action: "resume", sessionId };
  if (canReplay(caps)) return { action: "load", sessionId, transcript: "replace" };
  return { action: "none", reason: "unsupported" };
}

/** The binding states that authorize lazy session creation. Only a
 * provisional binding starts one; a failed first-send left NO session to
 * protect, so an explicit resend may lazy-create again.
 * Historical/restoration intents stay blocked — their session identity is
 * never silently replaced. */
export function mayCreateSession(binding: SessionBinding): boolean {
  if (binding.state === "provisional") return true;
  return binding.state === "failed-open"
    && binding.intent.kind === "first-send"
    && binding.sessionId === undefined;
}

/** Explicit recovery message for a blocked send — never a silent new session. */
export function establishmentError(binding: SessionBinding): string | undefined {
  const sid = binding.state !== "provisional" && "sessionId" in binding && binding.sessionId !== undefined
    ? ` ${binding.sessionId}`
    : "";
  switch (binding.state) {
    case "provisional":
    case "established":
      return undefined;
    case "opening-existing":
      return `Session${sid} is still opening — wait for it to finish before sending`;
    case "restoration-required":
      return `Session${sid} is awaiting restoration — reconnect to restore it before sending, or start a new chat`;
    case "auth-required":
      return `Sign-in is required to open session${sid} — sign in to retry opening it, or start a new chat`;
    case "failed-open":
      if (binding.intent.kind === "first-send") {
        return "Creating a session failed — send the message again, or start a new chat";
      }
      switch (binding.reason) {
        case "unsupported":
          return `The previous session (${binding.sessionId ?? "unknown"}) cannot be restored on this connection — start a new chat to continue in a fresh session`;
        case "gone":
          return `The previous session (${binding.sessionId ?? "unknown"}) no longer exists on the agent — start a new chat to continue in a fresh session`;
        default:
          return `The previous session (${binding.sessionId ?? "unknown"}) could not be restored — reconnect to retry, or start a new chat`;
      }
  }
}
