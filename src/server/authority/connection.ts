// N-3: connection-level tab commands. Duplication mints from the bound
// project; consumption binds only through the ticket's project, never a claim.
import { AGENTS_BROWSE_KEYS, CLONE_TICKET_SHAPE, PROJECT_FEED_KEYS, TAB_CLONE_KEYS, TAB_DUPLICATE_KEYS, TAB_RELEASE_KEYS, checkKeys } from "./payloads.js";
import { keysOnlyAuthorizer, projectBound, refuse, type Authorizer } from "./shared.js";

const tabDuplicate = projectBound(keysOnlyAuthorizer<"tab/duplicate">("duplicate", TAB_DUPLICATE_KEYS));

const tabRelease = projectBound(keysOnlyAuthorizer<"tab/release">("release", TAB_RELEASE_KEYS));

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

const projectFeed: Authorizer<"projects/feed-subscribe" | "projects/feed-unsubscribe"> = (envelope, ctx) => {
  const keys = checkKeys(envelope, PROJECT_FEED_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  return { ok: true, command: { command: ctx.command, target: { kind: "connection", projectId: null } } };
};

const agentsBrowse: Authorizer<"agents/browse"> = (envelope, ctx) => {
  const keys = checkKeys(envelope, AGENTS_BROWSE_KEYS, ctx.command);
  if (keys !== undefined) return refuse(keys);
  if (ctx.bound !== undefined) return refuse("agents/browse on a bound connection");
  const { browse } = envelope;
  if (typeof browse !== "string" || browse === "") return refuse("agents/browse without a project");
  return { ok: true, command: { command: ctx.command, target: { kind: "connection", projectId: null }, browse } };
};

export const CONNECTION_AUTHORIZERS = {
  "agents/browse": agentsBrowse,
  "tab/duplicate": tabDuplicate,
  "tab/clone": tabClone,
  "tab/release": tabRelease,
  "projects/feed-subscribe": projectFeed,
  "projects/feed-unsubscribe": projectFeed,
};
