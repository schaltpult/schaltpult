// The one catalog of user-visible message copy and classification.
// Pure: no DOM, no vscode. Every sentence here is the approved wording moved
// byte-for-byte from its former home; callers use `messageText(code, params)`
// or a named constant re-exported from their old module.
//
// Severity and lifetime follow the proposal (records are timeline rows, sticky
// messages are conditions, transient ones are events). They are not used for
// display yet.
//
// Each domain lives in its own `catalog/<domain>.ts` part; `CATALOG` composes
// them and the checks below keep the parts in step with the code list.
//
// Copy boundary: a sentence belongs here when it becomes a message center entry
// (it has severity, lifetime and dismissal). View copy that is rendered in
// place — headings, labels and sentences composed into a view — lives in
// `src/presentation/*Copy.ts` and is imported by every host that shows it.

import type { CatalogParams } from "./catalogParams.js";
import type { Catalog, CatalogEntry } from "./catalogShape.js";
import type { MessageCode } from "./model.js";
import { AGENT_CATALOG } from "./catalog/agent.js";
import { AGENT_MANAGEMENT_CATALOG } from "./catalog/agentManagement.js";
import { ATTACHMENTS_CATALOG } from "./catalog/attachments.js";
import { CARDS_CATALOG } from "./catalog/cards.js";
import { CHILD_CATALOG } from "./catalog/child.js";
import { CONNECTION_CATALOG } from "./catalog/connection.js";
import { CONTINUE_WITH_CATALOG } from "./catalog/continueWith.js";
import { CORE_CATALOG } from "./catalog/core.js";
import { DELIVERY_CATALOG } from "./catalog/delivery.js";
import { DUPLICATE_CATALOG } from "./catalog/duplicate.js";
import { FILES_CATALOG } from "./catalog/files.js";
import { HISTORY_CATALOG } from "./catalog/history.js";
import { NATIVE_CATALOG } from "./catalog/native.js";
import { NOTICES_CATALOG } from "./catalog/notices.js";
import { OPTIONS_CATALOG } from "./catalog/options.js";
import { RECOVERY_CATALOG } from "./catalog/recovery.js";
import { SECTIONS_CATALOG } from "./catalog/sections.js";
import { STOP_CATALOG } from "./catalog/stop.js";
import { TABS_CATALOG } from "./catalog/tabs.js";
import { TURN_CATALOG } from "./catalog/turn.js";

export type { AuthCardFailure, AuthCardState, CatalogParams } from "./catalogParams.js";
export type { Catalog, CatalogEntry } from "./catalogShape.js";

/** Arguments of `messageText`: none for fixed sentences, one params object otherwise. */
export type MessageArgs<C extends MessageCode> = [CatalogParams[C]] extends [undefined]
  ? []
  : [params: CatalogParams[C]];

/**
 * A producer's notice port (4G): one catalog sentence, surfaced by its host —
 * the panel's bar while it is open, a native info/error notification otherwise.
 */
export type CommandNotice = <C extends MessageCode>(code: C, ...args: MessageArgs<C>) => void;

const COMPOSED_CATALOG = {
  ...CORE_CATALOG,
  ...CHILD_CATALOG,
  ...RECOVERY_CATALOG,
  ...CARDS_CATALOG,
  ...TABS_CATALOG,
  ...TURN_CATALOG,
  ...CONNECTION_CATALOG,
  ...CONTINUE_WITH_CATALOG,
  ...DUPLICATE_CATALOG,
  ...DELIVERY_CATALOG,
  ...ATTACHMENTS_CATALOG,
  ...STOP_CATALOG,
  ...AGENT_CATALOG,
  ...NATIVE_CATALOG,
  ...OPTIONS_CATALOG,
  ...HISTORY_CATALOG,
  ...AGENT_MANAGEMENT_CATALOG,
  ...FILES_CATALOG,
  ...NOTICES_CATALOG,
  ...SECTIONS_CATALOG,
};

// Compile-time check: the parts cover every code exactly once (a duplicate key
// would shrink the union; a missing one would leave it short).
type PartKeys =
  | keyof typeof CORE_CATALOG
  | keyof typeof CHILD_CATALOG
  | keyof typeof RECOVERY_CATALOG
  | keyof typeof CARDS_CATALOG
  | keyof typeof TABS_CATALOG
  | keyof typeof TURN_CATALOG
  | keyof typeof CONNECTION_CATALOG
  | keyof typeof CONTINUE_WITH_CATALOG
  | keyof typeof DUPLICATE_CATALOG
  | keyof typeof DELIVERY_CATALOG
  | keyof typeof ATTACHMENTS_CATALOG
  | keyof typeof STOP_CATALOG
  | keyof typeof AGENT_CATALOG
  | keyof typeof NATIVE_CATALOG
  | keyof typeof OPTIONS_CATALOG
  | keyof typeof HISTORY_CATALOG
  | keyof typeof AGENT_MANAGEMENT_CATALOG
  | keyof typeof FILES_CATALOG
  | keyof typeof NOTICES_CATALOG
  | keyof typeof SECTIONS_CATALOG;
type AssertSame<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const PARTS_MATCH_CODES: AssertSame<PartKeys, MessageCode> = true;
void PARTS_MATCH_CODES;

export const CATALOG: Catalog = COMPOSED_CATALOG;

/** The catalog sentence for one code. */
export function messageText<C extends MessageCode>(code: C, ...args: MessageArgs<C>): string {
  const entry = CATALOG[code] as CatalogEntry<CatalogParams[C]>;
  return entry.text(args[0] as CatalogParams[C]);
}

/** The catalog sentence for a runtime code with runtime params (one cast). */
export function messageTextUnchecked(code: MessageCode, params: unknown): string {
  const entry = CATALOG[code] as { text(params: unknown): string };
  return entry.text(params);
}
