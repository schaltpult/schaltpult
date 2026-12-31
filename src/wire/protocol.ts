// Browser-safe wire protocol: the host→webview DTO unions.
// Data types only — no runtime imports, no host infrastructure; the webview
// bundle may type-import this module without dragging vscode or node code.
//
// Domain contracts live in ./protocol/*; this module is the barrel that keeps
// every existing `./protocol.js` import working, plus the `HostMessage` union
// that lists every host→view frame family.

import type { MessageCode } from "../messages/model.js";
import type { AuthCardMessage } from "./protocol/auth.js";
import type { CapturedFrames } from "./protocol/captures.js";
import type { ChildFrames } from "./protocol/children.js";
import type { ConfigFrames } from "./protocol/config.js";
import type { ContinueFrames } from "./protocol/continue.js";
import type { InteractionFrames } from "./protocol/interactions.js";
import type { PromptFrames } from "./protocol/prompts.js";
import type { RecoveryFrames } from "./protocol/recovery.js";
import type {
  MessageClearFrame,
  MessageSetFrame,
  MessagesSnapshotFrame,
  ViewFrames,
} from "./protocol/views.js";

/** Host→view frames plus the shell-local frames the browser delivers to a
 * mounted chat itself. The chat mount tolerates every variant it does not own. */
export type HostMessage =
  | ViewFrames
  | ChildFrames
  | RecoveryFrames
  | InteractionFrames
  | ConfigFrames
  | ContinueFrames
  | PromptFrames
  | CapturedFrames
  /** Inline auth card state for the named chat ("none" dismisses). */
  | AuthCardMessage
  /** One host sentence, typed by its catalog `code` (src/messages/noticeFrames.ts builds
   * it; `text` is the catalog sentence for the code and its params). Without a chat it is
   * one transient bar entry whose severity and lifetime come from the code's catalog entry.
   * A chat-scoped recovery refusal/stale notice names its chat and tone so the browser
   * renders one timeline row and announces it once. `childId` scopes a row to a displayed
   * child. */
  | {
      t: "notice";
      code: MessageCode;
      text: string;
      chatId?: string;
      childId?: string;
      tone?: "error" | "warning";
    }
  /** Host `MessageCenter` frames (messages refactor 3A): one message raised or
   * replaced (same key), one withdrawn, and the full set of host-owned messages
   * the receiving view should show (snapshot on presentation, resync, reconnect). */
  | MessageSetFrame
  | MessageClearFrame
  | MessagesSnapshotFrame;

export type {
  AuthAccountView,
  AuthCardMessage,
  AuthCardState,
  AuthManualEnvView,
  AuthManualMethodView,
  QuotaPoolView,
  QuotaView,
} from "./protocol/auth.js";
export type {
  BreadcrumbCrumb,
  ChildFactsView,
  ChildRecoveryKind,
  ChildRecoveryView,
} from "./protocol/children.js";
export type {
  AutoContinue,
  FailedWorkRowView,
  QueuedPromptDelta,
  QueuedPromptView,
  ScheduledHold,
  SubmissionMode,
  UsageLimitView,
} from "./protocol/config.js";
export type {
  ContinueAgentView,
  ContinueOptionsAnswer,
} from "./protocol/continue.js";
export type {
  ElicitationFieldView,
  ElicitationOptionView,
  PendingInteractionCard,
  SettledElicitationCard,
  SettledPermissionCard,
  ToolItemGate,
  UrlWarning,
} from "./protocol/interactions.js";
export type {
  EarlierPrompt,
  NamedPrompt,
  PermissionRuleOffer,
  PermissionRuleView,
  PermissionRulesAnswer,
  SavedPromptsAnswer,
} from "./protocol/prompts.js";
export type { RecoveryGate, RecoveryKind } from "./protocol/recovery.js";
export type {
  BackgroundItemView,
  CatalogSnapshot,
  ChatHeaderView,
  ChatItemView,
  MessageClearFrame,
  MessageSetFrame,
  UsageView,
} from "./protocol/views.js";
