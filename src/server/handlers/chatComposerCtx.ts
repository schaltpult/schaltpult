// The composer handlers' connection-facts port. Extracted from chatComposer.ts
// so the chat/send child does not import its parent back.

import type { ViewChannelDeps, ViewPort } from "../channelDeps.js";
import type { UploadIngress } from "../uploadIngress.js";

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type ChatComposerHandlersCtx = {
  readonly deps: Pick<
    ViewChannelDeps,
    "projects" | "modelFavorites" | "projectEvents" | "filesIo" | "savedPrompts" | "maxPromptFrameBytes" | "catalogFor"
  >;
  readonly ingress: UploadIngress;
  readonly state: Pick<ViewPort["state"], "viewContext" | "context" | "lease" | "focusedChatId" | "rootsPresentation">;
  /** The chat this connection displays right now, "" for none. */
  refuseSend(envelope: Record<string, unknown>, reason: string): void;
} & Pick<
  ViewPort,
  | "send" | "post" | "log" | "publishRoots" | "favoritesFor" | "tabId"
  | "postAttachments" | "descriptorOf" | "deliverSettledReceipt" | "receiptOf" | "submissionIdentity"
  | "runSafely" | "authorizedRuntime" | "centerOf" | "entryOf"
  | "showConsentCard" | "startGranted" | "consentIsDurable"
>;
