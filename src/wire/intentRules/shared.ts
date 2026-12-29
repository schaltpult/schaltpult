// Shared building blocks for the per-command intent rules. Types come from
// intentValidator.ts type-only, so the module graph stays acyclic at runtime.

import { reject, type Verdict } from "../../protocol/intentVerdict.js";
import type { ChildTarget } from "../../subagents/restrictedActions.js";
import type { PanelHostState } from "../intentValidator.js";
import type { ChatOnlyCommand, IntentCommand, OwnedChatId, PanelIntentFields } from "../panelIntents.js";

export { reject };

/** One captured turn identity: each present field must be an integer >= 1.
 * `paired` additionally rejects a lone generation or turn token. */
export function capturedTurnOf(
  raw: Record<string, unknown>,
  options: { paired: boolean },
): { ok: true; fields: { generation?: number; turnToken?: number } }
  | { ok: false; kind: "generation" | "turnToken" | "pair" } {
  const { generation, turnToken } = raw;
  if (generation !== undefined && (typeof generation !== "number" || !Number.isInteger(generation) || generation < 1)) {
    return { ok: false, kind: "generation" };
  }
  if (turnToken !== undefined && (typeof turnToken !== "number" || !Number.isInteger(turnToken) || turnToken < 1)) {
    return { ok: false, kind: "turnToken" };
  }
  if (options.paired && ((generation === undefined) !== (turnToken === undefined))) {
    return { ok: false, kind: "pair" };
  }
  return {
    ok: true,
    fields: {
      ...(typeof generation === "number" ? { generation } : {}),
      ...(typeof turnToken === "number" ? { turnToken } : {}),
    },
  };
}

/** What every rule gets besides the message and the state: the command
 * (narrowed to the rule's own), the shown chat it named, the recognised child
 * target, and whether that target owns a card. */
type IntentGate<C, ChatId> = {
  readonly command: C;
  readonly chatId: ChatId;
  readonly childTarget: ChildTarget | undefined;
  readonly ownsAnswerCard: (card: { childId?: string }) => boolean;
};

/** An interface with separate parameters, so a rule for several commands fits each one of them. */
interface Rule<in C, in ChatId, out Fields> {
  (raw: Record<string, unknown>, state: PanelHostState, gate: IntentGate<C, ChatId>): Verdict<Fields>;
}

/** What is left to check for one command after its spec's view, chat and keys. */
export type IntentRule<C extends IntentCommand> = Rule<C, OwnedChatId<C>, PanelIntentFields[C]>;

/** Accept with these fields; the validator adds the command. */
export function accept<F>(fields: F): { accepted: true; intent: F } {
  return { accepted: true, intent: fields };
}

/** Nothing left to check: the command names the shown chat and carries nothing else. */
export const chatOnly: IntentRule<ChatOnlyCommand> = (_raw, _state, { chatId }) => accept({ chatId });

/** Nothing left to check, and no fields. */
export const noFields: IntentRule<"webview/ready" | "welcome/add-agent" | "agent-form/override-cancel" | "agent-form/back"> =
  () => accept({});

/** The reason a message does not name the shown chat, or undefined. */
export function chatRefusal(raw: Record<string, unknown>, expected: string): string | undefined {
  if (typeof raw.chatId !== "string") return "non-string chatId";
  return raw.chatId === expected ? undefined : "chatId does not match the host-owned chat";
}
