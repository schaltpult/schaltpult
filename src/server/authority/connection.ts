// N-3: connection-level tab commands. Duplication mints from the bound
// project; consumption binds only through the ticket's project, never a claim.
import { CLONE_TICKET_SHAPE, TAB_CLONE_KEYS, TAB_DUPLICATE_KEYS, checkKeys } from "./payloads.js";
import { keysOnlyAuthorizer, projectBound, refuse, type Authorizer } from "./shared.js";

const tabDuplicate = projectBound(keysOnlyAuthorizer<"tab/duplicate">("duplicate", TAB_DUPLICATE_KEYS));

const tabClone: Authorizer<"tab/clone"> = (envelope, ctx) => {
  const keys = checkKeys(envelope, TAB_CLONE_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  // A connection that already holds a project never redeems.
  if (ctx.bound !== undefined) return refuse("tab/clone on a bound connection");
  const ticket = envelope.ticket;
  if (typeof ticket !== "string" || !CLONE_TICKET_SHAPE.test(ticket)) {
    return refuse("tab/clone without a valid ticket");
  }
  return { ok: true, command: { command: ctx.command, target: { kind: "clone", projectId: null, ticket } } };
};

export const CONNECTION_AUTHORIZERS = {
  "tab/duplicate": tabDuplicate,
  "tab/clone": tabClone,
};
