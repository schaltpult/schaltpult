// Shared types of the panel's intent-handler modules (`composer.ts`, `recovery.ts`,
// `welcome.ts`), which mirror the server's `server/handlers/*` split. Each module
// owns a command tuple and returns exactly those handlers; `createPanel` spreads them
// into one `INTENT_HANDLERS` map whose `satisfies` clause proves every intent is
// handled.

import type { IntentCommand, PanelIntent } from "../../wire/intentValidator.js";

// Extract<PanelIntent, { command: K }> would yield `never` for a grouped union
// member (its command is a union, not the single literal); this keeps the
// whole member for every key the member covers.
export type IntentFor<K extends IntentCommand> =
  PanelIntent extends infer P
    ? P extends { command: infer C }
      ? K extends C
        ? P
        : never
      : never
    : never;

export type IntentHandler<K extends IntentCommand> =
  (intent: IntentFor<K>) => unknown;

/** The handlers of one family: exactly the commands of its tuple, no more, no fewer. */
export type FamilyHandlers<C extends readonly IntentCommand[]> = {
  [K in C[number]]: IntentHandler<K>;
};

/** Resolves to `true` when no command is in both tuples, else to the shared commands:
 * a command claimed by two families fails to compile where the check is bound to `true`. */
export type Disjoint<A extends readonly IntentCommand[], B extends readonly IntentCommand[]> =
  [Extract<A[number], B[number]>] extends [never] ? true : Extract<A[number], B[number]>;
