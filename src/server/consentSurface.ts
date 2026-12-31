// The consent cluster out of attachView: the unanswered consent card, its
// reconnect answer slot, the consent message and the durable-flush helpers.
// The state (`consentSeq`, `pendingReconnectAnswer`) lives here. `startGranted`
// comes from createStopResume, which needs these helpers first, so it is
// attached late through `attachStartGranted`.

import type { ServerFrame } from "../wire/standaloneFrames.js";
import type { ConnectionState } from "./connectionState.js";
import type { ConnectionAccess } from "./connectionAccess.js";
import type { ChatApplication } from "../application/chatApplication.js";
import type { ConsentPending } from "./handlers/launchConsent.js";
import type { ActivationPorts } from "./projectTypes.js";
import type { ProjectRuntime } from "./projectTypes.js";
import type { ConsentPurpose } from "./tabContext.js";
import { entryFor, type CatalogEntry } from "../discovery/catalog.js";
import type { HostMessage } from "../wire/protocol.js";
import { launchTupleOf, type ConsentLaunchTuple } from "../storage/consentIdentity.js";
import { reconnectConsentDecision, flushConsentDurably } from "../application/chatCommands.js";
import { sameLaunchIdentity } from "../discovery/consent.js";
import { consentViewFrame } from "../host/consentView.js";
import { noticeFrame } from "../messages/noticeFrames.js";
import { errorMessage } from "../util/errorMessage.js";
import type { ContinuePayload } from "../application/continueWith.js";

type StartGranted = (runtime: ProjectRuntime, entry: CatalogEntry, startId?: string, continuation?: ContinuePayload) => Promise<void>;

type ConsentSurfaceCtx = {
  readonly conn: ConnectionState;
  readonly deps: {
    catalogFor(projectId: string | undefined): CatalogEntry[];
  };
  send(message: ServerFrame): void;
  post(message: HostMessage): void;
  postWelcome(): void;
  presentLiveChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void;
  activationPorts(runtime: ProjectRuntime): ActivationPorts;
  ensureFactsSubscribed(runtime: ProjectRuntime, application: ChatApplication): void;
  ensureAuthSubscribed(runtime: ProjectRuntime): void;
} & Pick<ConnectionAccess, "show" | "cover" | "runSafely">;

export function createConsentSurface(ctx: ConsentSurfaceCtx) {
  const {
    conn, deps, send, post, show, cover, postWelcome, presentLiveChat, runSafely,
    activationPorts, ensureFactsSubscribed, ensureAuthSubscribed,
  } = ctx;
  let consentSeq = 0;
  /** The live reconnect request awaiting a consent answer, if any. */
  let pendingReconnectAnswer: { consentChatId: string; answer(granted: boolean): void } | undefined;
  let lateStartGranted: StartGranted | undefined;

  /** The unanswered consent card this tab context still holds. */
  function consentPending(): ConsentPending | undefined {
    const surface = conn.context?.surface;
    if (surface?.kind !== "consent" || conn.context === undefined) return undefined;
    return {
      chatId: surface.chatId,
      projectId: conn.context.projectId,
      agentName: surface.agentName,
      agentDefinition: launchTupleOf(surface.agentDefinition),
      purpose: surface.purpose.kind === "reconnect"
        ? { kind: "reconnect", chatId: surface.purpose.chatId }
        : surface.purpose.kind === "continue"
          ? {
            kind: "continue",
            sourceChatId: surface.purpose.sourceChatId,
            text: surface.purpose.text,
            cut: surface.purpose.cut,
          }
          : { kind: "launch", ...(surface.purpose.startId !== undefined ? { startId: surface.purpose.startId } : {}) },
    };
  }

  /** The consent view DTO built from the stored pending identity and the live
   * catalog (the agent definition tuple is re-checked by every accept and on resume). */
  function consentMessage(runtime: ProjectRuntime, pending: ConsentPending): HostMessage & { t: "view"; view: "consent" } {
    const entry = entryFor(deps.catalogFor(runtime.projectId), pending.agentName);
    return consentViewFrame({
      chatId: pending.chatId,
      agentName: pending.agentName,
      displayName: entry?.agentDefinition.displayName ?? pending.agentName,
      agentDefinition: pending.agentDefinition,
      cwd: runtime.canonicalDir,
    });
  }

  function sameLaunchTuple(entry: CatalogEntry | undefined, agentDefinition: ConsentLaunchTuple): boolean {
    return entry !== undefined && sameLaunchIdentity(entry.name, entry.agentDefinition, agentDefinition);
  }

  function showConsentCard(
    runtime: ProjectRuntime,
    entry: CatalogEntry,
    purpose: ConsentPurpose,
    answer?: (granted: boolean) => void,
  ): void {
    if (pendingReconnectAnswer !== undefined) {
      const previous = pendingReconnectAnswer;
      pendingReconnectAnswer = undefined;
      previous.answer(false);
    }
    consentSeq++;
    const chatId = `consent-${consentSeq}`;
    if (purpose.kind === "reconnect" && answer !== undefined) {
      pendingReconnectAnswer = { consentChatId: chatId, answer };
    }
    cover("consent", {
      kind: "consent",
      chatId,
      agentName: entry.name,
      agentDefinition: launchTupleOf(entry.agentDefinition),
      purpose,
    });
    const pending = consentPending();
    if (pending !== undefined) send(consentMessage(runtime, pending));
  }

  function answerConsent(consentChatId: string, granted: boolean): boolean {
    const pending = pendingReconnectAnswer;
    if (pending === undefined || pending.consentChatId !== consentChatId) return false;
    pendingReconnectAnswer = undefined;
    pending.answer(granted);
    return true;
  }

  function restoreChatView(runtime: ProjectRuntime, chatId: string): void {
    const application = runtime.application();
    if (application !== undefined && application.registry.get(chatId) !== undefined) {
      presentLiveChat(runtime, application, chatId);
      return;
    }
    show({ kind: "launcher" });
    postWelcome();
  }

  function requestReconnectConsent(runtime: ProjectRuntime, entry: CatalogEntry, chatId: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const decision = reconnectConsentDecision(deps.catalogFor(runtime.projectId), runtime.consent, entry.name);
      if (decision.kind === "skip") {
        resolve(true);
        return;
      }
      showConsentCard(runtime, decision.entry, { kind: "reconnect", chatId }, resolve);
    });
  }

  function reconnectChatAfterConsent(runtime: ProjectRuntime, chatId: string): void {
    runSafely("consent/accept reconnect", (async () => {
      try {
        const { application } = runtime.activate(activationPorts(runtime));
        ensureFactsSubscribed(runtime, application);
        ensureAuthSubscribed(runtime);
        await application.service.reconnect(chatId);
      } catch (error) {
        if (conn.lease === "active") post(noticeFrame("recovery.reconnect-failed", { reason: errorMessage(error) }, { chatId, tone: "error" }));
      }
    })());
  }

  /**
   * An in-memory grant is launched only after its durable write
   * settles. A failed flush refuses the launch on every path, not just the
   * consent card that created the grant.
   */
  async function consentIsDurable(runtime: ProjectRuntime, granted?: CatalogEntry): Promise<boolean> {
    const flushed = await flushConsentDurably(runtime.consent, granted);
    if (!flushed.ok) {
      send(flushed.notice);
      return false;
    }
    return true;
  }

  function startGranted(runtime: ProjectRuntime, entry: CatalogEntry, startId?: string, continuation?: ContinuePayload): Promise<void> {
    if (lateStartGranted === undefined) throw new Error("consent surface: startGranted was not attached");
    return lateStartGranted(runtime, entry, startId, continuation);
  }

  function attachStartGranted(next: StartGranted): void {
    lateStartGranted = next;
  }

  return {
    consentPending,
    consentMessage,
    sameLaunchTuple,
    showConsentCard,
    answerConsent,
    restoreChatView,
    requestReconnectConsent,
    reconnectChatAfterConsent,
    consentIsDurable,
    startGranted,
    attachStartGranted,
  };
}
