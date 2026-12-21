// One stop transaction shared by the chat/* and overview/* families: request,
// confirm and cancel keep the same flow transition, runSafely label and
// publishRoots call.

import type { RetainedDraft } from "../application/stoppedWork.js";
import type { ConnectionState } from "./connectionState.js";
import type { ConnectionAccess } from "./connectionAccess.js";
import type { ProjectRuntime } from "./projectTypes.js";
import type { StopOutcome } from "./projectTypes.js";
import { beginStop, cancelStopConfirmation, confirmStop } from "./stopFlowState.js";

export type StopTransactionCtx = {
  readonly state: Pick<ConnectionState, "stopFlow" | "rootsPresentation" | "context">;
  draftOfChat(chatId: string): RetainedDraft;
  applyStopOutcome(chatId: string, outcome: StopOutcome): void;
  publishRoots(): void;
} & Pick<ConnectionAccess, "runSafely">;

export type StopTransactionKind = "request" | "confirm" | "cancel";

export function runStopTransaction(
  ctx: StopTransactionCtx,
  kind: StopTransactionKind,
  label: string,
  runtime: ProjectRuntime,
  chatId: string,
): void {
  if (kind === "cancel") {
    runtime.stoppedChats.cancelStop(chatId);
    // An aborted confirmation must not feed a stale order into a later stop.
    ctx.state.stopFlow = cancelStopConfirmation(ctx.state.stopFlow);
    ctx.publishRoots();
    return;
  }
  ctx.state.stopFlow = kind === "request"
    ? beginStop(ctx.state.stopFlow, chatId, ctx.state.rootsPresentation?.order() ?? [])
    : confirmStop(ctx.state.stopFlow, chatId, ctx.state.rootsPresentation?.order() ?? []);
  ctx.runSafely(label, runtime.stoppedChats.stop({ kind, tabId: ctx.state.context!.token, chatId, draft: ctx.draftOfChat(chatId) })
    .then(outcome => ctx.applyStopOutcome(chatId, outcome)));
}
