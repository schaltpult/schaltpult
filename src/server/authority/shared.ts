// N-3: the pieces every per-command authorizer shares: the authorizer
// signature, the context the prologue hands over, and the chat-identity,
// generation and shared-intent steps the authorizers compose. The helper
// bodies are moved verbatim from commandAuthority.ts.
import { validatePanelIntent, type PanelHostState, type PanelIntent } from "../../wire/intentValidator.js";
import { MAX_CHILD_ID_LENGTH } from "../../subagents/restrictedActions.js";
import type { AuthorityFacts, AuthorityVerdict, AuthorizedCommand, CommandTarget } from "./types.js";
import { AUTHORITY_KEYS, CHAT_ID_SHAPE, MAX_NAME_LENGTH, checkKeys, type PayloadResult } from "./payloads.js";

export type AuthorityCommandName = AuthorizedCommand["command"];

type ContextBase<C extends AuthorityCommandName> = {
  /** The wire command name, narrowed to the commands the authorizer serves. */
  readonly command: C;
  readonly facts: AuthorityFacts;
  readonly state: PanelHostState;
  /** The connection's bound project as the prologue read it. */
  readonly bound: string | undefined;
};

/**
 * What the prologue hands an authorizer after the envelope shape, command
 * membership, child-target allowlist, lease, tab, project claim and bound
 * project checks passed. `projectId` is the claimed project, or null for a
 * command the table lets run without one.
 */
export type AuthorityContext<C extends AuthorityCommandName = AuthorityCommandName> =
  ContextBase<C> & ({ readonly projectId: string } | { readonly projectId: null });

/** The context of a command the prologue only lets through with a project. */
export type BoundAuthorityContext<C extends AuthorityCommandName = AuthorityCommandName> =
  ContextBase<C> & { readonly projectId: string };

/** One command's complete authorization: its checks, payload parse, shared
 * intent step, view gates and typed target, in one place. */
export type Authorizer<C extends AuthorityCommandName = AuthorityCommandName> =
  (envelope: Record<string, unknown>, ctx: AuthorityContext<C>) => AuthorityVerdict;

export type BoundAuthorizer<C extends AuthorityCommandName = AuthorityCommandName> =
  (envelope: Record<string, unknown>, ctx: BoundAuthorityContext<C>) => AuthorityVerdict;

/** Every authority command has exactly one authorizer; a missing key fails to compile. */
export type AuthorizerTable = { readonly [C in AuthorityCommandName]: Authorizer<C> };

export function refuse(reason: string): AuthorityVerdict {
  return { ok: false, reason };
}

/**
 * An authorizer for a command whose table rule requires a project claim. The
 * prologue already refused a missing claim, so the refusal below is the same
 * text and can only fire if the table and this registry ever disagree.
 */
export function projectBound<C extends AuthorityCommandName>(run: BoundAuthorizer<C>): Authorizer<C> {
  return (envelope, ctx) => {
    if (ctx.projectId === null) return refuse(`${ctx.command} without a project authority`);
    return run(envelope, ctx);
  };
}

/** The envelope with the server-authority-only keys removed. */
export function intentFields(envelope: Record<string, unknown>): Record<string, unknown> {
  const intentRaw: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(envelope)) {
    if (!AUTHORITY_KEYS.includes(key)) intentRaw[key] = value;
  }
  return intentRaw;
}

/** The shared panel validator on exactly the intent fields. */
export function panelIntentOf(
  envelope: Record<string, unknown>,
  state: PanelHostState,
): { ok: true; intent: PanelIntent } | { ok: false; reason: string } {
  const verdict = validatePanelIntent(intentFields(envelope), state);
  if (!verdict.accepted) return { ok: false, reason: `intent rejected: ${verdict.reason}` };
  return { ok: true, intent: verdict.intent };
}

type ChatTargetCheck = { ok: true; projectId: string; chatId: string } | { ok: false; reason: string };
type BoundedChatIdCheck = { ok: true; chatId: string } | { ok: false; reason: string };

/** The chat-identity gate shared by every chat-scoped authority body. */
export function requireChatTarget(
  command: string,
  envelope: Record<string, unknown>,
  projectId: string | null,
  facts: AuthorityFacts,
): ChatTargetCheck {
  const chatId = envelope.chatId;
  if (typeof chatId !== "string" || chatId.length === 0) return { ok: false, reason: `${command} without a chat target` };
  if (projectId === null || !facts.chatExists(projectId, chatId)) return { ok: false, reason: `${command} for an unknown chat` };
  return { ok: true, projectId, chatId };
}

/** The optional generation equality shared by the chat and recovery bodies. */
export function staleOptionalGeneration(
  envelope: Record<string, unknown>,
  projectId: string,
  chatId: string,
  facts: AuthorityFacts,
): string | undefined {
  if (envelope.generation !== undefined) {
    const live = facts.generationOf(projectId, chatId);
    if (envelope.generation !== live) return "stale runtime generation";
  }
  return undefined;
}

/** The bounded host chat-id shape shared by resync and receipts. */
export function requireBoundedChatId(command: string, envelope: Record<string, unknown>): BoundedChatIdCheck {
  const chatId = envelope.chatId;
  if (typeof chatId !== "string" || !CHAT_ID_SHAPE.test(chatId)) {
    return { ok: false, reason: `${command} without a bounded chat id` };
  }
  return { ok: true, chatId };
}

/**
 * The child half of an answer's original owner. An
 * absent childId keeps the root gate byte-identical; a present one must name
 * an ANNOUNCED child of this chat (host facts only). The synthesized `ig:`
 * idle-group rows live in the same membership table but never own a request.
 */
export function childAnswerOwner(
  facts: AuthorityFacts,
  projectId: string,
  chatId: string,
  raw: unknown,
): { ok: true; childId?: string } | { ok: false; reason: string } {
  if (raw === undefined) return { ok: true };
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_CHILD_ID_LENGTH) {
    return { ok: false, reason: "answer without a bounded child owner" };
  }
  const ids = facts.childIdsByChat?.(projectId)[chatId] ?? [];
  if (!ids.includes(raw) || raw.startsWith("ig:")) {
    return { ok: false, reason: "answer for a child card with an unannounced owner" };
  }
  return { ok: true, childId: raw };
}

/** The typed-owner and live-generation gate shared by both answer bodies. */
export function answerOwner(
  envelope: Record<string, unknown>,
  projectId: string,
  chatId: string,
  facts: AuthorityFacts,
): { ok: true; requestId: string | number } | { ok: false; reason: string } {
  const requestId = envelope.requestId;
  if (typeof requestId !== "string" && typeof requestId !== "number") return { ok: false, reason: "answer without a typed request owner" };
  const interactionId = envelope.interactionId;
  if (typeof interactionId !== "string" || interactionId.length === 0 || interactionId.length > MAX_NAME_LENGTH) {
    return { ok: false, reason: "answer without a typed interaction owner" };
  }
  const child = childAnswerOwner(facts, projectId, chatId, envelope.childId);
  if (!child.ok) return { ok: false, reason: child.reason };
  if (facts.requestOwnerOf(projectId, chatId, requestId, interactionId, child.childId) !== "live") {
    return { ok: false, reason: "request owner is not live" };
  }
  if (envelope.generation === undefined) return { ok: false, reason: "answer without a generation" };
  return { ok: true, requestId };
}

/** One generic chat-target command. The shared panel validator accepted the
 * intent and every command in the group carries the same target shape; this
 * is the single place the command/intent association is erased. */
export function panelChatTargetCommand(
  command: AuthorizedCommand["command"],
  target: Extract<CommandTarget, { kind: "chat" }>,
  intent: PanelIntent,
): AuthorizedCommand {
  return { command, target, intent } as AuthorizedCommand;
}

/** Target kinds whose project may be absent (the table lets the command run unclaimed). */
type OptionalProjectKind = "configuration" | "settings" | "traffic" | "report" | "diagnostics";
/** Target kinds that always name a project; the authorizer is wrapped in `projectBound`. */
type BoundProjectKind = "project" | "files" | "duplicate" | "release";

/** The target kind the command table declares for `C`: a combinator call that
 * names any other kind fails to compile, as the old literal targets did. */
type TargetKindOf<C extends AuthorityCommandName> = CommandEntryOf<C>["target"]["kind"];
/** The table entries whose command set covers all of `C` (an entry may list more commands than `C`). */
type CommandEntryOf<C extends AuthorityCommandName, M = AuthorizedCommand> =
  M extends { command: infer K } ? ([C] extends [K] ? M : never) : never;

/** The payload the command table declares for `C` (never when it carries none). */
type PayloadOf<C extends AuthorityCommandName> =
  Extract<AuthorizedCommand, { command: C }> extends { payload: infer P } ? P : never;

/**
 * The verdict of an authorizer whose whole job is one target kind plus, when
 * the command carries one, its validated payload. This is the single place the
 * command/target/payload association is erased for the management-style
 * commands, as `panelChatTargetCommand` is for the chat-target group.
 */
function targetVerdict(
  command: AuthorityCommandName,
  kind: OptionalProjectKind | BoundProjectKind,
  projectId: string | null,
  payload?: { readonly value: unknown },
): AuthorityVerdict {
  const target = { kind, projectId } as CommandTarget;
  const authorized = payload === undefined ? { command, target } : { command, target, payload: payload.value };
  return { ok: true, command: authorized as AuthorizedCommand };
}

/**
 * "Validate the strict payload, then name the target": the payload validator
 * refuses with its own reason, the verdict carries the parsed payload. The
 * validator gets the wire command name for its key-check messages.
 */
export function payloadAuthorizer<C extends AuthorityCommandName>(
  targetKind: TargetKindOf<C> & OptionalProjectKind,
  validate: (envelope: Record<string, unknown>, command: C) => PayloadResult<PayloadOf<C>>,
): Authorizer<C>;
export function payloadAuthorizer<C extends AuthorityCommandName>(
  targetKind: TargetKindOf<C> & BoundProjectKind,
  validate: (envelope: Record<string, unknown>, command: C) => PayloadResult<PayloadOf<C>>,
): BoundAuthorizer<C>;
export function payloadAuthorizer(
  targetKind: OptionalProjectKind | BoundProjectKind,
  validate: (envelope: Record<string, unknown>, command: never) => PayloadResult<unknown>,
): Authorizer {
  return (envelope, ctx) => {
    const result = validate(envelope, ctx.command as never);
    if (!result.ok) return refuse(result.reason);
    return targetVerdict(ctx.command, targetKind, ctx.projectId, { value: result.payload });
  };
}

/** "Refuse any key outside `keys`, then name the target": a payload-free command. */
export function keysOnlyAuthorizer<C extends AuthorityCommandName>(
  targetKind: TargetKindOf<C> & OptionalProjectKind,
  keys: readonly string[],
): Authorizer<C>;
export function keysOnlyAuthorizer<C extends AuthorityCommandName>(
  targetKind: TargetKindOf<C> & BoundProjectKind,
  keys: readonly string[],
): BoundAuthorizer<C>;
export function keysOnlyAuthorizer(
  targetKind: OptionalProjectKind | BoundProjectKind,
  keys: readonly string[],
): Authorizer {
  return (envelope, ctx) => {
    const refusal = checkKeys(envelope, keys, ctx.command);
    if (refusal !== undefined) return refuse(refusal);
    return targetVerdict(ctx.command, targetKind, ctx.projectId);
  };
}
