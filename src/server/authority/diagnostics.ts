// N-3: the read-only diagnostic projections and the traffic ring controls.
// None carries a panel intent. Read targets are project-optional: the channel
// performs its own claimed-vs-bound comparison.
import {
  REPORT_READ_KEYS,
  TRAFFIC_ENABLE_KEYS,
  TRAFFIC_MUTATE_KEYS,
  TRAFFIC_READ_KEYS,
  checkKeys,
} from "./payloads.js";
import { keysOnlyAuthorizer, projectBound, refuse, type Authorizer } from "./shared.js";

/** Diagnostics are a read-only project projection — no panel intent. */
const diagnosticsRead: Authorizer<"diagnostics/read"> = (envelope, ctx) => {
  if (envelope.chatId !== undefined) {
    // An unclaimed read resolves to the bound project, matching the
    // handler's `claim ?? boundProjectId ?? null` resolution.
    const target = ctx.projectId ?? ctx.facts.boundProjectId() ?? null;
    if (typeof envelope.chatId !== "string" || envelope.chatId.length === 0 || target === null || !ctx.facts.chatExists(target, envelope.chatId)) {
      return refuse("diagnostics/read for an unknown chat");
    }
  }
  return { ok: true, command: { command: ctx.command, target: { kind: "diagnostics", projectId: ctx.projectId } } };
};

/** Traffic reads carry the claimed project (null = unbound). */
const trafficRead = keysOnlyAuthorizer<"traffic/read">("traffic", TRAFFIC_READ_KEYS);

const trafficEnable = projectBound<"traffic/enable">((envelope, ctx) => {
  const keys = checkKeys(envelope, TRAFFIC_ENABLE_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  // The warned opt-in is a host-verified fact, never UI copy.
  if (envelope.acknowledge !== true) return refuse("traffic/enable requires an explicit acknowledge");
  return { ok: true, command: { command: ctx.command, target: { kind: "project", projectId: ctx.projectId } } };
});

const trafficMutate = projectBound(keysOnlyAuthorizer<"traffic/disable" | "traffic/clear">("project", TRAFFIC_MUTATE_KEYS));

/** The report carries the claimed project (null = unbound). */
const reportRead = keysOnlyAuthorizer<"report/read">("report", REPORT_READ_KEYS);

export const DIAGNOSTICS_AUTHORIZERS = {
  "diagnostics/read": diagnosticsRead,
  "traffic/read": trafficRead,
  "traffic/enable": trafficEnable,
  "traffic/disable": trafficMutate,
  "traffic/clear": trafficMutate,
  "report/read": reportRead,
};
