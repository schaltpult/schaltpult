// The typed outputs of the command authority: live facts, typed targets, the
// authorized command union and the per-command payloads. A leaf module under
// ./authority/, so the authorizers and commandAuthority.ts do not import each
// other for types.

import type { OverviewIntent } from "../../agentOverview/contract.js";
import type { AgentsIntent } from "../../agentsView/contract.js";
import type { AgentsValidatorState } from "../../agentsView/intentValidator.js";
import type { AuthorityCommand, COMMAND_TABLE } from "../../protocol/commandTable.js";
import type { BrowserCommandFields } from "../../wire/browserCommands.js";
import type { PanelIntent, PanelIntentFields } from "../../wire/panelIntents.js";

/** A handover leaves the displaced closure "superseded" — a
 * terminal fence, distinct from a transport that simply closed. */
type AuthorityLease = "active" | "disconnected" | "superseded";

/** Live server facts the authority layer checks against — never client claims. */
export type AuthorityFacts = {
  /** This connection only shows the Agents pane of a project. */
  browsing?(): boolean;
  /** The connection's own lease (transport close releases it only). */
  lease(): AuthorityLease;
  /** This connection's tab identity; a forged tabId is refused. */
  tabId(): string;
  /** The project this connection bound to on its first authoritative
   * command; undefined until then. Never reassigned. */
  boundProjectId(): string | undefined;
  projectExists(projectId: string): boolean;
  chatExists(projectId: string, chatId: string): boolean;
  /** Live generation of the chat in the CLAIMED project; undefined = unknown
   * chat. Every identity lookup carries the project id so membership and
   * turn/request facts can never be answered by different projects. */
  generationOf(projectId: string, chatId: string): number | undefined;
  /** Captured turn token of the chat's live turn, if any. */
  turnTokenOf(projectId: string, chatId: string): number | undefined;
  /** Ownership of a typed answer. "live" only when ONE
   * pending card carries this requestId, this interactionId and this child
   * identity (undefined = root). A requestId of card A with the interactionId
   * of card B is never "live". */
  requestOwnerOf(projectId: string, chatId: string, requestId: string | number, interactionId: string, childId?: string): "live" | "unknown";
  /** A live flow exists for the chat and explicit retry is possible —
   * a retained establishment, no in-flight attempt. Read from the runtime. */
  authRetryable(projectId: string, chatId: string): boolean;
  /** The live flow's presentation state; undefined = no flow. */
  authFlowState(projectId: string, chatId: string): string | undefined;
  /** Live root membership of the CLAIMED project. Optional so pure
   * authority tests that never route overview intents stay unchanged. */
  openChatIds?(projectId: string): readonly string[];
  /** Chats the host recovery authority currently offers a
   * confirmed Restart for. Optional; absent = no chat is offered. */
  restartOfferedChatIds?(projectId: string): readonly string[];
  /** Announced child ids per live root of the claimed
   * project — the shared validator's real membership gate. Absent = none. */
  childIdsByChat?(projectId: string): Record<string, readonly string[]>;
  /** The chat's live timeline revision bounds roots/ack;
   * undefined = unknown chat. */
  timelineRevisionOf?(projectId: string, chatId: string): number | undefined;
  /** The child's live revision bounds a child ack;
   * undefined = unknown child. 0 is the empty snapshot baseline. */
  childRevisionOf?(projectId: string, chatId: string, childId: string): number | undefined;
  /** The chat this tab's context last presented (chat or its
   * ended/stopped surface); undefined = the tab presents no root. A resync for
   * this chat is authorized even after it retired, so the handler can answer
   * `resync-failed`; any other chat is refused. */
  surfacedChatId?(): string | undefined;
  /** The child this connection currently displays, absent
   * while the root is displayed. A captured child claim must equal it; the
   * scope itself is still read host-side at dispatch. */
  displayedChildId?(): string | undefined;
  /** This connection's own Agents row membership — agent
   * names and session rows of its last posted snapshot. Absent = none. */
  agentsState?(projectId: string): AgentsValidatorState;
};

/** Discriminated, browser-safe command targets (explicit, never fake-empty). */
export type CommandTarget =
  | { kind: "project"; projectId: string }
  | { kind: "connection"; projectId: string | null }
  | { kind: "consent"; projectId: string; chatId: string }
  | { kind: "chat"; projectId: string; chatId: string }
  | { kind: "turn"; projectId: string; chatId: string; turnToken: number }
  | { kind: "answer"; projectId: string; chatId: string; requestId: string | number; generation: number; childId?: string }
  /** A pending root URL elicitation — the card is re-read host-side;
   * the target carries only its identity and live generation. An
   * optional child owner names the displayed child's card. */
  | { kind: "elicitation"; projectId: string; chatId: string; interactionId: string; generation: number; childId?: string }
  | { kind: "stopped-work"; projectId: string; recordId: string; resolution: "overwrite" | undefined }
  /** Global authoring has no project authority; project writes do. */
  | { kind: "configuration"; projectId: string | null }
  /** Durable behavioral settings; a global write is project-less. */
  | { kind: "settings"; projectId: string | null }
  /** The traffic ring's explicit project target. Read is
   * project-optional (unbound is legal); writes always name a project. */
  | { kind: "traffic"; projectId: string | null }
  /** The sanitized report. Read is project-optional; the
   * handler performs the claimed-vs-bound comparison itself. */
  | { kind: "report"; projectId: string | null }
  /** Diagnostics are project-optional (an unclaimed tab gets an
   * explicit frame); the handler resolves claim-then-binding itself. */
  | { kind: "diagnostics"; projectId: string | null }
  /** Explicit retry targets the live flow of one chat; no method id,
   * no prompt and no text ever rides this target. */
  | { kind: "auth"; projectId: string; chatId: string }
  /** This connection's own read acknowledgment. An optional child id scopes it to one announced, displayed
   * child's own revision space. */
  | { kind: "read"; projectId: string; chatId: string; revision: number; childId?: string }
  /** Duplication is project-bound; the handler mints the
   * one-use ticket from this connection's own context. */
  | { kind: "duplicate"; projectId: string }
  /** The client leaves the project with this connection. */
  | { kind: "release"; projectId: string }
  /** Consumption is connection-level. The explicit null
   * project keeps the dispatch-time binding out of a clone envelope — the
   * handler binds only after a successful consume. */
  | { kind: "clone"; projectId: null; ticket: string }
  /** A fresh snapshot pair for one root this tab presents. */
  | { kind: "resync"; projectId: string; chatId: string }
  /** A receipt lookup/ack/restore. The action id names work this
   * connection's own tab context accepted — it is never a credential. */
  | { kind: "receipt"; projectId: string; chatId: string; actionId: string }
  /** Explicit recovery/discard of one chat-owned
   * failed row. The destination is never in the envelope — the handler writes
   * this connection's own draft or retained slot. */
  | {
      kind: "failed-work";
      projectId: string;
      chatId: string;
      itemId: string | undefined;
      recoveryId: string;
      resolution: "replace" | "append" | undefined;
      expectedRevision: number | undefined;
    }
  /** 53: contained project files. No path rides the target — the
   * payload carries a validated project-relative string only. */
  | { kind: "files"; projectId: string };

/** What the authorizer hands the handler of a command that carries no intent
 * but does carry values, checked and without what the target already names. */
export type CommandPayloads = {
  [C in
    | "files/read" | "files/list"
    | "configuration/agent-definition-save" | "configuration/agent-definition-remove"
    | "configuration/agent-remove-plan" | "configuration/agent-remove-confirm"
    | "settings/save" | "settings/remove" | "settings/permission-rule-remove"
    | "agents/browse"
  ]: BrowserCommandFields[C];
} & {
  [C in "child/viewport" | "captured/body" | "captured/copy" | "captured/copy-result"]:
    Omit<BrowserCommandFields[C], "chatId">;
} & {
  "chat/url-open-result": Pick<BrowserCommandFields["chat/url-open-result"], "outcome" | "reason">;
  // Shared with the native panel, but the server checks them itself.
  "chat/partial-form": Omit<PanelIntentFields["chat/partial-form"], "chatId">;
  "chat/auto-approve-toggle": Omit<PanelIntentFields["chat/auto-approve-toggle"], "chatId">;
  "chat/dismiss-health": Omit<PanelIntentFields["chat/dismiss-health"], "chatId">;
  "message/dismiss": PanelIntentFields["message/dismiss"];
  "message/action": PanelIntentFields["message/action"];
};

type SharedIntent = PanelIntent | OverviewIntent | AgentsIntent;

/** The kind of target the command table declares, with what is certain for one command. */
type TargetOf<C extends AuthorityCommand> =
  Extract<CommandTarget, { kind: (typeof COMMAND_TABLE)[C]["target"] }>
  & (C extends "failed/recover" | "failed/discard" | "failed/retry" ? { itemId: string } : unknown);

type BodyOf<C extends AuthorityCommand> =
  C extends keyof CommandPayloads ? { payload: CommandPayloads[C] }
  : C extends SharedIntent["command"] ? { intent: Extract<SharedIntent, { command: C }> }
  : unknown;

/** One authorized command: its target, and its checked payload or intent.
 * Derived from the command table, so a new command needs no entry here. */
export type AuthorizedCommand = {
  [C in AuthorityCommand]: { command: C; target: TargetOf<C> } & BodyOf<C>;
}[AuthorityCommand];

/** The authorized form of one command, or of any of several. */
export type AuthorizedOf<C extends AuthorityCommand> = Extract<AuthorizedCommand, { command: C }>;

/** The same for a handler that needs only the target, never the intent. */
export type TargetedOf<C extends AuthorityCommand> = C extends unknown ? Omit<AuthorizedOf<C>, "intent"> : never;

export type AuthorityVerdict =
  | { ok: true; command: AuthorizedCommand }
  | { ok: false; reason: string };

/** The commands of the browser's Agents pane. */
export type AgentsAuthorityCommand = Exclude<Extract<AuthorityCommand, `agents/${string}`>, "agents/browse">;
export type OverviewAuthorityCommand = Extract<AuthorityCommand, `overview/${string}`>;
