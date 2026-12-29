// Host-owned pure overview intent authorization: the
// narrow overview allowlist and the per-command predicates. Pure and
// synchronous — validated before any mutation or await (validate-before-
// mutate). permittedActions on cards is a HINT for rendering, never
// authority: the host revalidates membership, state, ownership, and action
// availability in the coordinator when handling an accepted intent.

import type { OverviewIntent, OverviewIntentCommand } from "./contract.js";
import { childTargetOf } from "../subagents/restrictedActions.js";
import { OVERVIEW_COMMANDS } from "../protocol/intentSurface.js";
import { memberOf, reject as sharedReject, type Verdict } from "../protocol/intentVerdict.js";
import { strictUnknownKeyReason } from "../protocol/strictIntentKeys.js";
import { OVERVIEW_ALLOWED_KEYS } from "./overviewKeys.js";
import { isPlainObject } from "../util/guards.js";

export const OVERVIEW_COMMAND_LIST = OVERVIEW_COMMANDS;



// Exhaustive both ways: a missing or an extra command is a compile error.
type CommandsMatch = [OverviewIntentCommand] extends [(typeof OVERVIEW_COMMAND_LIST)[number]]
  ? [(typeof OVERVIEW_COMMAND_LIST)[number]] extends [OverviewIntentCommand]
    ? true
    : never
  : never;
const commandsMatch: CommandsMatch = true;
void commandsMatch;

const ALLOWED_OVERVIEW_COMMANDS: ReadonlySet<string> = new Set<string>(OVERVIEW_COMMAND_LIST);

function isOverviewIntentCommand(command: string): command is OverviewIntentCommand {
  return ALLOWED_OVERVIEW_COMMANDS.has(command);
}

type OverviewIntentVerdict = Verdict<OverviewIntent>;

/** Host-owned open-chat membership the validator gates targeted intents on. */
export type OverviewHostState = {
  openChatIds: readonly string[];
  /** Chats the host recovery authority currently offers a
   * confirmed Restart for — the narrow bridge for overview/restart-request.
   * Absent = no chat is offered. */
  restartOfferedChatIds?: readonly string[];
  /** Announced child ids per open root (the read
   * seam) — the membership gate for child-targeted intents. */
  childIdsByChat?: Record<string, readonly string[]>;
};

function reject(reason: string): OverviewIntentVerdict {
  return sharedReject(reason);
}

/** A targeted intent's chatId: a non-empty string that is an open chat
 * (same gate copy as the panel validator's chat/focus membership gate). */
function memberChatId(raw: Record<string, unknown>, state: OverviewHostState): string | OverviewIntentVerdict {
  return memberOf(raw, "chatId", state.openChatIds, "chatId is not an open chat");
}

/** Validate an inbound overview webview message against the host's open-chat
 * membership. Rejection happens before any host mutation. */
export function validateOverviewIntent(raw: unknown, state: OverviewHostState): OverviewIntentVerdict {
  if (!isPlainObject(raw)) return reject("malformed payload");
  const command = raw.command;
  if (typeof command !== "string") return reject("non-string command");
  if (!isOverviewIntentCommand(command)) return reject("unknown command");
  // The single strict-key policy (shared helper), applied per command
  // before any state gate or mutation.
  const unexpected = strictUnknownKeyReason(raw, OVERVIEW_ALLOWED_KEYS[command]);
  if (unexpected !== undefined) return reject(unexpected);
  switch (command) {
    case "overview/local-ui":
      // §14.4 belt 2: local UI open/closed is a boolean UI-state fact; the
      // host mirrors it into a keybinding context key (never an action).
      const open = raw.open;
      if (typeof open !== "boolean") return reject("invalid open flag");
      return { accepted: true, intent: { command: "overview/local-ui", open } };
    case "overview/ready":
    case "overview/find":
    case "overview/mark-all-read":
      return { accepted: true, intent: { command } };
    case "overview/start": {
      // Untargeted, but the card-menu variant may name its card as
      // the launcher prefill source — a plain optional string, never gated
      // (the host degrades an unknown id to the default prefill).
      const from = raw.chatId;
      if (from !== undefined && typeof from !== "string") return reject("invalid chatId");
      return {
        accepted: true,
        intent: { command, ...(from !== undefined ? { chatId: from } : {}) },
      };
    }
    case "overview/activate":
    case "overview/mark-unread":
    case "overview/cancel-turn":
    case "overview/close-request":
    case "overview/close-confirm":
    case "overview/close-cancel": {
      const chatId = memberChatId(raw, state);
      return typeof chatId === "string" ? { accepted: true, intent: { command, chatId } } : chatId;
    }
    case "overview/restart-request": {
      // The narrow bridge — membership AND a live host restart
      // offer, and a strict key allowlist (no method/file/agent payloads);
      // all rejected before any host mutation.
      const chatId = memberChatId(raw, state);
      if (typeof chatId !== "string") return chatId;
      if (!(state.restartOfferedChatIds ?? []).includes(chatId)) {
        return reject("no restart offer for this chat");
      }
      return { accepted: true, intent: { command, chatId } };
    }
    case "overview/next-input": {
      // Untargeted — the global attention action is never
      // source-membership-gated; an optional chatId is a stale renderer
      // source (already-open documents), tolerated but never authority
      // (same tolerance as overview/start's prefill source).
      const from = raw.chatId;
      if (from !== undefined && typeof from !== "string") return reject("invalid chatId");
      return { accepted: true, intent: { command, ...(from !== undefined ? { chatId: from } : {}) } };
    }
    case "overview/rename": {
      // String + non-empty-trim only; the title never reaches
      // innerHTML. Bounded at 1k like the panel rename cap.
      const chatId = memberChatId(raw, state);
      if (typeof chatId !== "string") return chatId;
      if (typeof raw.title !== "string" || raw.title.trim().length === 0) return reject("invalid title");
      if (raw.title.length > 1_000) return reject("title exceeds the 1k cap");
      return { accepted: true, intent: { command, chatId, title: raw.title } };
    }
    case "overview/pin": {
      const chatId = memberChatId(raw, state);
      if (typeof chatId !== "string") return chatId;
      if (typeof raw.pinned !== "boolean") return reject("invalid pinned flag");
      return { accepted: true, intent: { command, chatId, pinned: raw.pinned } };
    }
    case "overview/select-child":
    case "overview/toggle-expand":
    case "overview/toggle-idle-group":
    case "overview/child-cancel": {
      // MemberChatId + announced-child membership + shape bound +
      // strict key allowlist — all BEFORE any host mutation. The membership
      // set comes from the read seam; a child of ANOTHER root is not
      // this chat's member. Toggle-idle-group rides the same gate —
      // its childId is the host-minted `ig:` group id, which childRowsOf
      // emits as an announced row. child-cancel reaches the wire only
      // through the aggregate's cancelChildWork chain, which revalidates
      // fresh.
      const chatId = memberChatId(raw, state);
      if (typeof chatId !== "string") return chatId;
      const target = childTargetOf(raw);
      if (target === undefined) return reject("invalid childId");
      if (!(state.childIdsByChat?.[chatId] ?? []).includes(target.childId)) {
        return reject("childId is not an announced child of this chat");
      }
      return { accepted: true, intent: { command, chatId, childId: target.childId } };
    }
  }
  return reject("unhandled command"); // unreachable: the allow-list is exhaustive
}
