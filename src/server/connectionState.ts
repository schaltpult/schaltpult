// N-2 (server): the per-connection facts `attachView` shares with its handler
// modules.
//
// These used to be closure `let`s of `attachView` passed to each handler family
// through getter/setter pairs on its ctx. `attachView` creates one
// `ConnectionState` and hands the same object to every family that needs it
// (typed per family as a `Pick` of the fields it touches), so a read is
// `ctx.state.view` and a write is `ctx.state.view = next`. There is no pair to
// keep in step; a new shared fact is added here only.
//
// Fields private to `attachView` (launching chat, consent sequence, the
// subscription handles, the child-view bookkeeping) stay closure `let`s, and the
// agent-removal plan is owned by `handlers/configuration.ts`.

import { createViewContext, type ChatViewContext } from "../application/viewContext.js";
import type { createSnapshotDelivery } from "../presentation/chatViewPresenter.js";
import type { HostMessage } from "../wire/protocol.js";
import type { PanelHostState } from "../wire/intentValidator.js";
import { noRecoveryConfirmations, type RecoveryConfirmations } from "./confirmationState.js";
import type { RootsPresentation } from "./rootsPresentation.js";
import { noStopFlow, type StopFlow } from "./stopFlowState.js";
import type { TabContext } from "./tabContext.js";

export type ChatOpMessage = Extract<HostMessage, { t: "op" }>;
export type OpDelivery = ReturnType<typeof createSnapshotDelivery<ChatOpMessage>>;

export type ConnectionLease = "active" | "disconnected" | "superseded";

/** What this connection presents. `behind` is the chat that was shown before a
 * consent card or a start covered it; "" when there was none. */
export type Shown =
  | { kind: "launcher" }
  | { kind: "stopped"; chatId: string; title: string }
  | { kind: "consent" | "starting"; behind: string }
  | { kind: "chat"; chatId: string }
  | { kind: "child"; chatId: string; childId: string };

const VIEW_OF = {
  launcher: "welcome",
  stopped: "welcome",
  consent: "consent",
  starting: "transitioning",
  chat: "show-chat",
  child: "show-child",
} as const satisfies Record<Shown["kind"], PanelHostState["view"]>;

export type ConnectionState = {
  /** Gates every frame the connection sends; only `attachView` writes it. */
  lease: ConnectionLease;
  /** The project this connection works with; absent until the first bind. */
  boundProjectId: string | undefined;
  /** This connection is the Agents pane of a project it does not present: no
   * tab context, no chat, and no frames but those of the pane. */
  browsing: boolean;
  /** The tab context resolved on the first project bind. Every object below
   * aliases it, so a refresh reuses the same selection, draft, viewport,
   * partial forms, read state and retained work. */
  context: TabContext | undefined;
  /** Pre-bind placeholder: no command that needs a project may run before the
   * first bind, and none of those commands touch the view context. */
  viewContext: ChatViewContext;
  /** The resume token the next bind may present (webview/ready only). */
  pendingResumeToken: string | undefined;
  /** Configuration/settings broadcasts reach a connection that works with the
   * project. A tab that only selected the project keeps its own catalog
   * snapshot and receives cross-tab notices instead. */
  receivesProjectBroadcasts: boolean;
  /** Written by `show` (`connectionAccess.ts`), which keeps the selection and
   * the tab's surface in step. The next three only read it. */
  shown: Shown;
  readonly view: PanelHostState["view"];
  /** The displayed chat or the one behind a consent card or a start; "" for none. */
  readonly focusedChatId: string;
  /** The child this connection displays; absent = the root. */
  readonly displayedChild: { chatId: string; childId: string } | undefined;
  /** This connection's roots presentation, created on project bind. */
  rootsPresentation: RootsPresentation | undefined;
  /** The one stop flow — a scoped decision awaiting confirmation, the chat this
   * connection is retiring, and the creation order captured BEFORE a stop
   * removes the root (successor: next → previous → launcher). */
  stopFlow: StopFlow;
  /** The two per-connection recovery confirmations. */
  recoveryConfirmations: RecoveryConfirmations;
  /** The restart confirmation lease is per connection — a displaced or closed
   * tab can never confirm another tab's arming. */
  restartRefusalPosted: boolean;
  /** The chat this connection launched and awaits its registration for
   * (P-5: read and written by the fact handlers). */
  launchingChatId: string | undefined;
  /** Chats this connection has presented (aliases the tab context's set). */
  seenChats: Set<string>;
  /** Retained stopped-work record ids, by chat (aliases the tab context's map). */
  retainedStop: Map<string, string>;
};

/** A connection that has bound nothing and presents the welcome view. */
export function createConnectionState(): ConnectionState {
  return {
    lease: "active",
    boundProjectId: undefined,
    browsing: false,
    context: undefined,
    viewContext: createViewContext(),
    pendingResumeToken: undefined,
    receivesProjectBroadcasts: false,
    shown: { kind: "launcher" },
    get view() { return VIEW_OF[this.shown.kind]; },
    get focusedChatId() {
      const { shown } = this;
      if (shown.kind === "chat" || shown.kind === "child") return shown.chatId;
      return shown.kind === "consent" || shown.kind === "starting" ? shown.behind : "";
    },
    get displayedChild() { return this.shown.kind === "child" ? this.shown : undefined; },
    rootsPresentation: undefined,
    stopFlow: noStopFlow(),
    recoveryConfirmations: noRecoveryConfirmations(),
    restartRefusalPosted: false,
    launchingChatId: undefined,
    seenChats: new Set<string>(),
    retainedStop: new Map<string, string>(),
  };
}
