// N-3: retained-work and failed-work commands. Neither carries a panel
// intent: the membership is the project plus this connection's own tab
// identity (checked by the prologue), and the handler resolves the acting
// connection's own destination.
import {
  FAILED_ID_SHAPE,
  FAILED_WORK_KEYS,
  MAX_FAILED_CHAT_ID,
  checkKeys,
} from "./payloads.js";
import { projectBound, refuse } from "./shared.js";

/** Failed work is chat-owned but the destination is
 * tab-owned; the envelope carries identity only. */
const failedWork = projectBound<"failed/recover" | "failed/discard" | "failed/recovery-state" | "failed/retry">((envelope, ctx) => {
  const command = ctx.command;
  const keys = checkKeys(envelope, FAILED_WORK_KEYS, command);
  if (keys !== undefined) return refuse(keys);
  const chatId = envelope.chatId;
  if (typeof chatId !== "string" || chatId.length === 0 || chatId.length > MAX_FAILED_CHAT_ID) {
    return refuse(`${command} without a bounded chat id`);
  }
  const recoveryId = envelope.recoveryId;
  if (typeof recoveryId !== "string" || !FAILED_ID_SHAPE.test(recoveryId)) {
    return refuse(`${command} without a bounded recovery id`);
  }
  const itemId = envelope.itemId;
  let item: string | undefined;
  if (command === "failed/recovery-state") {
    if (itemId !== undefined) return refuse(`${command} never names an item`);
  } else if (typeof itemId !== "string" || !FAILED_ID_SHAPE.test(itemId)) {
    return refuse(`${command} without a bounded item id`);
  } else {
    item = itemId;
  }
  const resolution = envelope.resolution;
  if (command !== "failed/recover" && resolution !== undefined) return refuse(`${command} with a resolution`);
  if (resolution !== undefined && resolution !== "replace" && resolution !== "append") {
    return refuse(`${command} with an invalid resolution`);
  }
  const rawRevision = envelope.expectedRevision;
  let expectedRevision: number | undefined;
  if (rawRevision !== undefined) {
    if (command === "failed/retry") return refuse(`${command} with an expected revision`);
    if (typeof rawRevision !== "number" || !Number.isSafeInteger(rawRevision) || rawRevision < 0) {
      return refuse(`${command} needs a non-negative safe integer expectedRevision`);
    }
    expectedRevision = rawRevision;
  }
  const appliedResolution: "replace" | "append" | undefined =
    resolution === "replace" || resolution === "append" ? resolution : undefined;
  const target = {
    kind: "failed-work" as const,
    projectId: ctx.projectId,
    chatId,
    recoveryId,
    resolution: appliedResolution,
    expectedRevision,
  };
  if (command === "failed/recovery-state") {
    return { ok: true, command: { command, target: { ...target, itemId: undefined } } };
  }
  if (item === undefined) return refuse(`${command} without a bounded item id`);
  return { ok: true, command: { command, target: { ...target, itemId: item } } };
});

const stoppedWork = projectBound<"stop/recover" | "stop/discard">((envelope, ctx) => {
  const recordId = envelope.recordId;
  if (typeof recordId !== "string" || recordId.length === 0 || recordId.length > 256) return refuse(`${ctx.command} without an owned record id`);
  if (envelope.resolution !== undefined && envelope.resolution !== "overwrite") return refuse(`${ctx.command} with an invalid resolution`);
  return {
    ok: true,
    command: {
      command: ctx.command,
      target: {
        kind: "stopped-work",
        projectId: ctx.projectId,
        recordId,
        resolution: envelope.resolution === "overwrite" ? "overwrite" : undefined,
      },
    },
  };
});

export const WORK_RECOVERY_AUTHORIZERS = {
  "failed/recover": failedWork,
  "failed/discard": failedWork,
  "failed/recovery-state": failedWork,
  "failed/retry": failedWork,
  "stop/recover": stoppedWork,
  "stop/discard": stoppedWork,
};
