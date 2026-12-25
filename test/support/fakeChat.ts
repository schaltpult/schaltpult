// Partial ChatAggregate fakes. Production code calls every ChatAggregate
// method directly (no `?.`), so a fake that implements only part of the type
// must still answer the members the code under test reads. `fakeChat` adds the
// ones the fake left out: each answers `undefined`, exactly what the former
// optional call produced for an absent member. The object is completed in
// place, so closures and counters the test keeps on it stay the same object.

import type { ChatAggregate } from "../../src/chat/chatTypes.js";

type Methods = {
  [K in keyof ChatAggregate as ChatAggregate[K] extends (...args: never[]) => unknown ? K : never]: ChatAggregate[K];
};

/** Members production reads on a chat that a fake may not implement. */
const ABSENT_ANSWERS = [
  "answeredElicitations",
  "answeredPermissions",
  "authMethods",
  "autoApprove",
  "availableCommands",
  "cancelChildWork",
  "connectionIdentity",
  "healthDismissed",
  "latestUsage",
  "pendingInteractions",
  "protocolVersion",
  "queuedProjection",
  "resolveInteraction",
  "sessionOptions",
  "setSessionTitle",
  "sessionTitle",
  "setOption",
  "state",
  "subagentTree",
  "turnHealth",
  "turnIdentity",
] as const satisfies readonly (keyof Methods)[];

/** Typed partial fake: the overrides must match the ChatAggregate member types. */
export function fakeChat<T extends Partial<Methods>>(overrides: T): T & ChatAggregate {
  return completeChat(overrides) as T & ChatAggregate;
}

/** For fakes whose members carry fake-specific shapes (state with a bare
 * phase string, call counters…) that the exact ChatAggregate types reject. */
export function completeChat<T extends object>(parts: T): T {
  const target = parts as Record<string, unknown>;
  for (const name of ABSENT_ANSWERS) {
    if (!(name in target)) target[name] = () => undefined;
  }
  // Host facts newer than a partial fake answer their default safely.
  if (!("childNodes" in target)) target.childNodes = () => [];
  if (!("sendNowOffered" in target)) target.sendNowOffered = () => false;
  if (!("sendNowDefault" in target)) target.sendNowDefault = () => false;
  if (!("requestInFlight" in target)) target.requestInFlight = () => false;
  // A partial fake chat is a new conversation until told otherwise.
  if (!("firstPromptPending" in target)) target.firstPromptPending = () => true;
  // A queue-show lookup on a partial fake answers absent, never throwing.
  if (!("queuedPromptText" in target)) {
    target.queuedPromptText = () => ({ found: false as const });
  }
  // The real aggregate's redactor is the identity when the host has none, and a failed
  // prompt is recorded as a `prompt failed: …` notice row.
  if (!("redactText" in target)) target.redactText = (text: string): string => text;
  if (!("reportPromptFailure" in target)) {
    target.reportPromptFailure = (_error: unknown, localDetail: string): void => {
      const appendNotice = target.appendNotice;
      if (typeof appendNotice === "function") appendNotice(`prompt failed: ${localDetail}`);
    };
  }
  return parts;
}
