import type { ChatAggregate } from "../../src/chat/chatTypes.js";

/** 40-13 (AM-08): cancel through the live captured identity — the same
 * contract every production entrypoint uses. An absent turn gets an
 * unmatchable target, so the guarded aggregate refuses it (zero effects). */
export function cancelCapturedTurn(chat: ChatAggregate): Promise<boolean> {
  const identity = chat.turnIdentity();
  if (identity.status === "active") {
    return chat.cancelTurn({ generation: identity.generation, turnToken: identity.turnToken });
  }
  return chat.cancelTurn({ generation: chat.connectionIdentity()?.generation ?? 0, turnToken: Number.NaN });
}
