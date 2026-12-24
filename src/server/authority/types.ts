// The typed outputs of the command authority: live facts, typed targets, the
// authorized command union and the per-command payloads. A leaf module under
// ./authority/, so the authorizers and commandAuthority.ts do not import each
// other for types.

import type { PanelIntent } from "../../wire/intentValidator.js";
import type { OverviewIntent } from "../../agentOverview/contract.js";
import type { AgentsValidatorState } from "../../agentsView/intentValidator.js";
import type { AgentsIntent } from "../../agentsView/contract.js";
import type { AgentDefinition } from "../../connection/spawnTypes.js";
import type { AgentDefinitionScope } from "../../discovery/catalog.js";
import type { SettingsKey } from "../settings.js";
import type { PartialFormValues } from "../../application/partialForms.js";
import type { MessageActionFields, MessageDismissFields } from "../../messages/messageIntents.js";

/** A handover leaves the displaced closure "superseded" — a
 * terminal fence, distinct from a transport that simply closed. */
export type AuthorityLease = "active" | "disconnected" | "superseded";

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

export type AuthorizedCommand = {
  command: "welcome/click";
  target: Extract<CommandTarget, { kind: "project" }>;
  intent: Extract<PanelIntent, { command: "welcome/click" }>;
} | {
  /** Receipt lookup, acknowledgment and restore. No
   * panel intent — this connection's tab context is the whole authority. */
  command: "receipt/read" | "receipt/ack" | "receipt/restore";
  target: Extract<CommandTarget, { kind: "receipt" }>;
} | {
  /** Project-bound mint; no panel intent, no payload. */
  command: "tab/duplicate";
  target: Extract<CommandTarget, { kind: "duplicate" }>;
} | {
  /** The last command of a connection; no panel intent, no payload. */
  command: "tab/release";
  target: Extract<CommandTarget, { kind: "release" }>;
} | {
  /** Makes this connection the Agents pane of one project, for good. */
  command: "agents/browse";
  target: Extract<CommandTarget, { kind: "connection" }>;
  browse: string;
} | {
  /** Reads across projects; the session is the whole authority. */
  command: "projects/feed-subscribe" | "projects/feed-unsubscribe";
  target: Extract<CommandTarget, { kind: "connection" }>;
} | {
  /** Connection-level consume; the ticket is the authority. */
  command: "tab/clone";
  target: Extract<CommandTarget, { kind: "clone" }>;
} | {
  /** A silent per-root resync; no panel intent, no payload. */
  command: "chat/resync";
  target: Extract<CommandTarget, { kind: "resync" }>;
} | {
  /** Recovery and discard are authority-only shell
   * commands; this connection's tab context is the whole destination authority. */
  command: "failed/recover" | "failed/discard" | "failed/retry";
  target: Extract<CommandTarget, { kind: "failed-work" }> & { itemId: string };
} | {
  command: "failed/recovery-state";
  target: Extract<CommandTarget, { kind: "failed-work" }>;
} | {
  /** 53: a contained project read. No panel intent — the payload is
   * validated by its own strict validator and the handler resolves the root. */
  command: "files/read";
  target: Extract<CommandTarget, { kind: "files" }>;
  payload: FilesReadPayload;
} | {
  /** 53: one contained directory listing; no panel intent. */
  command: "files/list";
  target: Extract<CommandTarget, { kind: "files" }>;
  payload: FilesListPayload;
} | {
  /** Captured body request. Bounded ids only: no path, no
   * body text, no client token. The handler re-reads the live ToolItem. */
  command: "captured/body";
  target: Extract<CommandTarget, { kind: "chat" }>;
  payload: CapturedBodyPayload;
} | {
  /** A handle resolve or host-confirmed copy. The handle alone is not
   * authority: the handler rechecks the whole owner tuple against live state. */
  command: "captured/resolve" | "captured/copy";
  target: Extract<CommandTarget, { kind: "chat" }>;
  payload: CapturedHandlePayload;
} | {
  /** The page's clipboard verdict for a row it armed. Bounded
   * ids and a literal outcome only — never text, a path or a handle. */
  command: "captured/copy-result";
  target: Extract<CommandTarget, { kind: "chat" }>;
  payload: CapturedCopyResultPayload;
} | {
  command: "consent/accept" | "consent/decline";
  target: Extract<CommandTarget, { kind: "consent" }>;
  intent: Extract<PanelIntent, { command: "consent/accept" | "consent/decline" }>;
} | {
  command: "chat/draft";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/draft" }>;
} | {
  /** Browser byte ingress and removal. The shared intent
   * validator owns the base64/name/id bounds; the handler decodes once into
   * the host byte store and never echoes bytes or an owner tuple. */
  command: "chat/attach-client-file";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/attach-client-file" }>;
} | {
  /** Real-byte paste follows the same strict key policy. */
  command: "chat/attach-paste-image";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/attach-paste-image" }>;
} | {
  /** A pasted file-manager URI is authorized only so the host
   * can answer with a refusal. The uri is authority for nothing and must
   * never be read by a browser handler. */
  command: "chat/attach-paste-uri";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/attach-paste-uri" }>;
} | {
  /** Removal resolves one opaque id against the draft owner. */
  command: "chat/attach-remove";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/attach-remove" }>;
} | {
  /** The shared queue controls. Membership of the
   * chat and of the queued id are re-read host-side; a foreign tab or forged
   * id changes nothing. */
  command: "chat/queue-remove" | "chat/queue-clear" | "chat/queue-resume" | "chat/queue-update" | "chat/queue-send" | "chat/queue-show" | "chat/prompts";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/queue-remove" | "chat/queue-clear" | "chat/queue-resume" | "chat/queue-update" | "chat/queue-send" | "chat/queue-show" | "chat/prompts" }>;
} | {
  /** Requests for the message box; the answer goes to this connection only. */
  command: "chat/list-files";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/list-files" }>;
} | {
  command: "chat/saved-prompts" | "chat/saved-prompt-set" | "chat/saved-prompt-remove";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/saved-prompts" | "chat/saved-prompt-set" | "chat/saved-prompt-remove" }>;
} | {
  /** The shared option pick. Advertised-value and
   * owning-chat gates live in the shared intent validator. */
  command: "chat/option-select";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/option-select" }>;
} | {
  /** The star intent. The same owning-chat,
   * Model-category, advertised-value and boolean gates live in the shared
   * intent validator; this union only types the accepted shape. */
  command: "chat/option-favorite";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/option-favorite" }>;
} | {
  /** This connection's viewport for the NAMED chat — the
   * switch-away report names the outgoing chat after the selection moved. */
  command: "chat/anchor";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/anchor" }>;
} | {
  /** The browser-only child viewport report. It is
   * accepted even when the connection no longer displays that child (a
   * switch-away report) and never reaches the shared validator's chat/anchor. */
  command: "child/viewport";
  target: Extract<CommandTarget, { kind: "chat" }>;
  payload: ChildViewportPayload;
} | {
  command: "chat/send";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/send" }>;
} | {
  /** 53: a stored transcript location. The intent carries
   * bounded ids only; the handler resolves the agent-reported path host-side
   * against the receipt-time cwd and applies containment. */
  command: "tool/open-location";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "tool/open-location" }>;
} | {
  /** v2: stop one advertised item on a live chat. The intent carries the
   * bounded row id only; the aggregate re-reads the advertised marker. */
  command: "tool/cancel-item";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "tool/cancel-item" }>;
} | {
  /** Fork the session into a new chat. A row id is a hint only: the aggregate
   * re-reads the cursor the agent currently offers for it. */
  command: "chat/fork";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/fork" }>;
} | {
  /** Go back to before one prompt. The row id is a hint only, as for a fork. */
  command: "chat/rewind";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/rewind" }>;
} | {
  command: "webview/ready";
  target: Extract<CommandTarget, { kind: "connection" }>;
  intent: Extract<PanelIntent, { command: "webview/ready" }>;
} | {
  command: "chat/cancel-turn";
  target: Extract<CommandTarget, { kind: "turn" }>;
  intent: Extract<PanelIntent, { command: "chat/cancel-turn" }>;
} | {
  command: "chat/permission-answer";
  target: Extract<CommandTarget, { kind: "answer" }>;
  intent: Extract<PanelIntent, { command: "chat/permission-answer" }>;
} | {
  /** A form/URL elicitation answer. The intent is the shared
   * panel intent, so the same content bounds and card ownership apply. */
  command: "chat/elicitation-answer";
  target: Extract<CommandTarget, { kind: "answer" }>;
  intent: Extract<PanelIntent, { command: "chat/elicitation-answer" }>;
} | {
  /** The browser reports the outcome of its own open attempt.
   * No panel intent — the host re-reads the pending URL card and settles only
   * on `opened`. */
  command: "chat/url-open-result";
  target: Extract<CommandTarget, { kind: "elicitation" }>;
  payload: UrlOpenResultPayload;
} | {
  /** Tab-local partial form values; no panel intent. */
  command: "chat/partial-form";
  target: Extract<CommandTarget, { kind: "chat" }>;
  payload: PartialFormPayload;
} | {
  command: "chat/stop" | "chat/close-stop" | "chat/close-keep";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/stop" | "chat/close-stop" | "chat/close-keep" }>;
} | {
  /** The opening tab's own in-flight load; the
   * shared validator gates it on this connection's overlay fact. */
  command: "chat/cancel-load";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/cancel-load" }>;
} | {
  /** Owner-scoped retained work; the tab authority is the connection
   * itself, so a foreign tab id can never address another tab's record. */
  command: "stop/recover" | "stop/discard";
  target: Extract<CommandTarget, { kind: "stopped-work" }>;
} | {
  /** Read-only diagnostic projection of the bound project;
   * no panel intent and no state change. */
  command: "diagnostics/read";
  target: Extract<CommandTarget, { kind: "diagnostics" }>;
} | {
  /** Authorized management read of the bound project's effective
   * agent definitions. No panel intent and no state change. */
  command: "configuration/read";
  target: Extract<CommandTarget, { kind: "configuration" }>;
} | {
  /** Whole agent definition configuration write on the named layer.
   * No panel intent; the payload is validated by its own strict validator. */
  command: "configuration/agent-definition-save";
  target: Extract<CommandTarget, { kind: "configuration" }>;
  payload: AgentDefinitionSavePayload;
} | {
  /** Remove a project override only. No retirement, no affected set;
   * the exact removed tuple's grant is the only grant revoked. */
  command: "configuration/agent-definition-remove";
  target: Extract<CommandTarget, { kind: "configuration" }>;
  payload: AgentDefinitionRemovePayload;
} | {
  /** State the removal scope and the current affected set. */
  command: "configuration/agent-remove-plan";
  target: Extract<CommandTarget, { kind: "configuration" }>;
  payload: AgentRemovalPlanPayload;
} | {
  /** Confirm the shown plan; the channel recomputes it first. */
  command: "configuration/agent-remove-confirm";
  target: Extract<CommandTarget, { kind: "configuration" }>;
  payload: AgentRemovalConfirmPayload;
} | {
  /** Withdraw the pending removal plan without any effect. */
  command: "configuration/agent-remove-cancel";
  target: Extract<CommandTarget, { kind: "configuration" }>;
} | {
  /** Authorized management read of the effective settings. No panel
   * intent and no state change. */
  command: "settings/read";
  target: Extract<CommandTarget, { kind: "settings" }>;
} | {
  /** Whole-value settings write on the named layer. The
   * payload is validated by its own strict validator. */
  command: "settings/save";
  target: Extract<CommandTarget, { kind: "settings" }>;
  payload: SettingsSavePayload;
} | {
  /** Remove a layer entry (a project override restores inheritance). */
  command: "settings/remove";
  target: Extract<CommandTarget, { kind: "settings" }>;
  payload: SettingsRemovePayload;
} | {
  /** The project's "always allow" rules. Rules are made only by an answer on a card. */
  command: "settings/permission-rules";
  target: Extract<CommandTarget, { kind: "settings" }>;
} | {
  command: "settings/permission-rule-remove";
  target: Extract<CommandTarget, { kind: "settings" }>;
  payload: PermissionRuleRemovePayload;
} | {
  /** The temporary root-chat approval override. Memory-only on the
   * owning aggregate; bounded boolean payload, no panel intent. */
  command: "chat/auto-approve-toggle";
  target: Extract<CommandTarget, { kind: "chat" }>;
  payload: ChatAutoApprovePayload;
} | {
  /** The user dismissed the presented chat's current stall. */
  command: "chat/dismiss-health";
  target: Extract<CommandTarget, { kind: "chat" }>;
  payload: ChatDismissHealthPayload;
} | {
  /** 3A: the user dismissed a host-owned message. The key is looked up in the
   * project's own MessageCenter, so a forged key changes nothing. */
  command: "message/dismiss";
  target: Extract<CommandTarget, { kind: "project" }>;
  payload: MessageDismissFields;
} | {
  /** 3A: the user pressed a button of a host-owned message; the host checks the
   * message offers that action id and runs its own dispatch table. */
  command: "message/action";
  target: Extract<CommandTarget, { kind: "project" }>;
  payload: MessageActionFields;
} | {
  /** Read-only traffic projection; project-optional so an
   * unbound connection can be told capture is off with `bound: false`. */
  command: "traffic/read";
  target: Extract<CommandTarget, { kind: "traffic" }>;
} | {
  /** Explicit, acknowledged capture state changes. A foreign
   * project target keeps the generic refusals — no ring is touched. */
  command: "traffic/enable" | "traffic/disable" | "traffic/clear";
  target: Extract<CommandTarget, { kind: "project" }>;
} | {
  /** Read-only sanitized report. Project sections require the
   * bound project; every claim receives an explicit response frame. */
  command: "report/read";
  target: Extract<CommandTarget, { kind: "report" }>;
} | {
  /** Shared panel intents — the validator gates state and method id. */
  command: "chat/auth-pick";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/auth-pick" }>;
} | {
  command: "chat/auth-sign-in";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/auth-sign-in" | "chat/auth-sign-out" }>;
} | {
  command: "chat/auth-sign-out";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/auth-sign-in" | "chat/auth-sign-out" }>;
} | {
  command: "chat/auth-cancel";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/auth-cancel" }>;
} | {
  /** Standalone-only explicit retry; no panel intent. */
  command: "chat/auth-retry";
  target: Extract<CommandTarget, { kind: "auth" }>;
} | {
  /** Presentation-only dismissal/reopen; no panel intent. */
  command: "chat/auth-dismiss" | "chat/auth-open";
  target: Extract<CommandTarget, { kind: "chat" }>;
} | {
  /** A revision-scoped read acknowledgment of this tab. */
  command: "roots/ack";
  target: Extract<CommandTarget, { kind: "read" }>;
} | {
  /** Root navigation verbs. Chat-scoped intents are
   * validated by the shared overview validator against live membership. */
  command: "overview/activate" | "overview/toggle-expand" | "overview/toggle-idle-group" | "overview/close-request" | "overview/close-confirm" | "overview/close-cancel" | "overview/restart-request" | "overview/cancel-turn" | "overview/mark-unread";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<OverviewIntent, { command: "overview/activate" | "overview/toggle-expand" | "overview/toggle-idle-group" | "overview/close-request" | "overview/close-confirm" | "overview/close-cancel" | "overview/restart-request" | "overview/cancel-turn" | "overview/mark-unread" }>;
} | {
  command: "overview/pin";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<OverviewIntent, { command: "overview/pin" }>;
} | {
  command: "overview/rename";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<OverviewIntent, { command: "overview/rename" }>;
} | {
  /** Local child selection from the overview; the
   * shared validator's announced-child membership is the whole authority. */
  command: "overview/select-child";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<OverviewIntent, { command: "overview/select-child" }>;
} | {
  /** Counterpart navigation from one linked directed
   * message. Row identity only — a bounded message id; the host re-reads the
   * root store entry and resolves the counterpart through the live tree. */
  command: "directed/open";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "directed/open" }>;
} | {
  /** Local breadcrumb/root selection from the child view. */
  command: "child/select";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "child/select" }>;
} | {
  /** One authorized cancel activation. The shared
   * validator's announced-child membership is the shape/membership authority;
   * the aggregate revalidates every grant fact before the one send. */
  command: "child/cancel-work";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "child/cancel-work" }>;
} | {
  /** The shared renderer's recovery and reconnect intents.
   * The shared panel validator owns every state gate; the target is chat-only. */
  command: "chat/reconnect" | "recovery/retry" | "recovery/new-session" | "recovery/new-session-confirm" | "recovery/new-session-cancel" | "recovery/restart-request" | "recovery/restart-confirm" | "recovery/restart-cancel";
  target: Extract<CommandTarget, { kind: "chat" }>;
  intent: Extract<PanelIntent, { command: "chat/reconnect" | "recovery/retry" | "recovery/new-session" | "recovery/new-session-confirm" | "recovery/new-session-cancel" | "recovery/restart-request" | "recovery/restart-confirm" | "recovery/restart-cancel" }>;
} | {
  /** Connection-scoped navigation; projectId is nullable for
   * an unbound connection whose next-input has no target anyway. */
  command: "overview/start" | "overview/next-input";
  target: Extract<CommandTarget, { kind: "connection" }>;
  intent: Extract<OverviewIntent, { command: "overview/start" | "overview/next-input" }>;
} | {
  /** This connection's own Agents discovery family.
   * The target is the claimed project; the per-connection session resolves
   * the agent's operation slot host-side. */
  command: AgentsAuthorityCommand;
  target: Extract<CommandTarget, { kind: "project" }>;
  intent: Extract<AgentsIntent, { command: AgentsAuthorityCommand }>;
};

export type AuthorityVerdict =
  | { ok: true; command: AuthorizedCommand }
  | { ok: false; reason: string };

/** Commands the browser slice delivers; everything else is refused by default.
 * Exported so an evidence suite can enumerate the LIVE set instead of a copy
 * that drifts when a command is added. */

/** This step's browser Agents family — expand, refresh,
 * load-more, retry, the inline consent grant and the per-operation sign-in.
 * Copy/forget/open join later plans. */
export type AgentsAuthorityCommand =
  | "agents/toggle-expand"
  | "agents/refresh"
  | "agents/load-more"
  | "agents/retry"
  | "agents/consent"
  | "agents/authenticate"
  | "agents/copy-result"
  | "agents/forget-session"
  | "agents/open-session";

export type AgentDefinitionSavePayload = {
  scope: AgentDefinitionScope;
  name: string;
  agentDefinition: AgentDefinition;
  expectedRevision: string | null;
};

export type AgentRemovalScope = "global" | "project";

export type AgentDefinitionRemovePayload = {
  scope: "project";
  name: string;
  expectedRevision: string | null;
};

export type AgentRemovalPlanPayload = {
  name: string;
  scope: AgentRemovalScope;
};

export type AgentRemovalConfirmPayload = {
  name: string;
};

export type SettingsWriteScope = "global" | "project";

export type SettingsSavePayload = {
  scope: SettingsWriteScope;
  key: SettingsKey;
  value: unknown;
  expectedRevision: string | null;
};

export type PermissionRuleRemovePayload = { id: string };
export type SettingsRemovePayload = {
  scope: SettingsWriteScope;
  key: SettingsKey;
  expectedRevision: string | null;
};

/** The bounded temporary approval toggle — never a policy object. */
export type ChatAutoApprovePayload = {
  enabled: boolean;
};

/** Optional captured turn identity for the health dismissal. */
export type ChatDismissHealthPayload = {
  generation?: number;
  turnToken?: number;
};

/** What the browser may report after a host-resolved open. */
export type UrlOpenResultPayload = {
  outcome: "opened" | "blocked" | "failed";
  /** Bounded code — never the URL or agent text. */
  reason?: string;
};

/** One connection's tab-local partial form values. */
export type PartialFormPayload = {
  interactionId: string;
  values: PartialFormValues;
  /** Present iff the values belong to a child-owned form card. */
  childId?: string;
};

/** One connection's reading position for one child.
 * The child is announced by host facts; nothing here is a client authority. */
export type ChildViewportPayload = {
  childId: string;
  anchorItemId?: string;
  pinned: boolean;
};

/** 53: project-relative read target. The path is a client-relative
 * string, never an authority; `line` is an optional display hint. */
export type FilesReadPayload = {
  path: string;
  line?: number;
};

/** 53: one directory per request; `""` is the project root. */
export type FilesListPayload = {
  path: string;
};

/** Exactly one captured side, named by bounded ids. */
export type CapturedBodyPayload =
  | { toolCallId: string; diffIndex: number; childId?: string }
  | { toolCallId: string; field: "input" | "output"; childId?: string };

/** A handle resolve or copy names the captured side by owner ids and
 * the opaque token. Text, paths and client clipboard data are never accepted. */
export type CapturedHandlePayload =
  | { token: string; toolCallId: string; diffIndex: number; childId?: string }
  | { token: string; toolCallId: string; field: "input" | "output"; childId?: string };

/** The page reports only what its clipboard write did. */
export type CapturedCopyResultPayload = {
  toolCallId: string;
  field: "input" | "output";
  outcome: "copied" | "failed" | "no-adapter";
  childId?: string;
};
