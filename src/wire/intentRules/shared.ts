// Shared building blocks for the per-command intent rules: the rule and gate
// types plus the verdict helpers several families use. Types come from
// intentValidator.ts type-only, so the module graph stays acyclic at runtime.

import { reject as sharedReject } from "../../protocol/intentVerdict.js";
import type { ChildTarget } from "../../subagents/restrictedActions.js";
import type { IntentCommand, IntentVerdict, PanelHostState } from "../intentValidator.js";

/** What the validatePanelIntent preamble hands every rule: the command (narrowed to the
 * rule's own commands), the recognised child target, and the frozen-owner predicate. */
export type IntentGate<C extends IntentCommand = IntentCommand> = {
  readonly command: C;
  readonly childTarget: ChildTarget | undefined;
  readonly ownsAnswerCard: (card: { childId?: string }) => boolean;
};

/** One command's view and ownership policy, run after the shared preamble. */
export type IntentRule<C extends IntentCommand = IntentCommand> = (
  raw: Record<string, unknown>,
  state: PanelHostState,
  gate: IntentGate<C>,
) => IntentVerdict;

export function reject(reason: string): IntentVerdict {
  return sharedReject(reason);
}

/** Connection-wide commands key on the OWNING ROOT chatId —
 * they validate from the child view (show-child) exactly as from show-chat;
 * every send-family gate below stays plain show-chat only. */
export function inChatSurfaceView(state: PanelHostState): boolean {
  return state.view === "show-chat" || state.view === "show-child";
}

/** Answers validate from both chat-surface
 * views, but the restricted child view accepts ONLY child-targeted answers —
 * a childless (root-shaped) answer from show-child fails closed before the
 * frozen-owner match can ever pair it with a root card. */
export function answerViewGate(state: PanelHostState, command: string, childTarget: ChildTarget | undefined): string | undefined {
  if (state.view === "show-chat") return undefined;
  if (state.view !== "show-child") return `${command} outside the chat view`;
  if (childTarget === undefined) return `${command} from the child view requires a childId`;
  return undefined;
}

export function owningChatId(raw: Record<string, unknown>, expected: string): string | IntentVerdict {
  if (typeof raw.chatId !== "string") return reject("non-string chatId");
  if (raw.chatId !== expected) return reject("chatId does not match the host-owned chat");
  return raw.chatId;
}
