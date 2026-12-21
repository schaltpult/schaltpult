// The unreachable child view both hosts present when the child a user asks to
// see has left the tree (retired or never announced): the strip facts of a
// historical, non-cancellable "Subagent" under the root, and the banner frame.
// The banner text is the shared `composeChildRecovery` copy.

import type { ChildFactsView, HostMessage } from "../wire/protocol.js";
import { composeChildRecovery } from "../host/childRecoveryCopy.js";

/** The strip facts of an unreachable child; `rootLabel` is the root's title. */
export function unreachableChildFacts(rootLabel: string, rootChatId: string): ChildFactsView {
  return {
    designation: "Subagent",
    breadcrumb: [{ label: rootLabel, chatId: rootChatId }],
    pinnedNotice: "",
    cancelPermitted: false,
    cancelPending: false,
    historical: true,
    usage: null,
    usageHistorical: false,
    dirs: {},
  };
}

/** The `unreachable` banner frame of a child view. */
export function unreachableChildRecoveryFrame(chatId: string, childId: string): Extract<HostMessage, { t: "child-recovery" }> {
  return { t: "child-recovery", chatId, childId, kind: "unreachable", text: composeChildRecovery({ kind: "unreachable" }) };
}
