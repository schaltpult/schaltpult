// The composer handlers' connection-facts port. Extracted from chatComposer.ts
// so the chat/send child does not import its parent back.

import type { ServerFrame } from "../../wire/standaloneFrames.js";
import type { AttachmentDraft } from "../../attachments/attachmentDraft.js";
import type { ReceiptView } from "../../application/submissionReceipts.js";
import type {
  AttachmentDescriptor,
  SubmissionAcceptanceRecord,
  SubmissionIdentity,
} from "../../application/submissionAcceptance.js";
import type { ChatRegistryEntry } from "../../chat/chatRegistry.js";
import type { HostMessage } from "../../wire/protocol.js";
import type { Log } from "../../util/log.js";
import type { ConnectionState } from "../connectionState.js";
import type { ConnectionAccess } from "../connectionAccess.js";
import type { ModelFavoritesStore } from "../modelFavoritesStore.js";
import type { SavedPrompts } from "../../chat/savedPrompts.js";
import type { ProjectFilesIo } from "../../files/projectFiles.js";
import type { ProjectEvents } from "../projectEvents.js";
import type { ProjectRuntimes } from "../projects.js";
import type { ProjectRuntime } from "../projectTypes.js";
import type { TabContext } from "../tabContext.js";
import type { UploadIngress } from "../uploadIngress.js";

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type ChatComposerHandlersCtx = {
  readonly deps: {
    readonly projects: ProjectRuntimes;
    readonly modelFavorites?: ModelFavoritesStore;
    readonly projectEvents: ProjectEvents;
    readonly filesIo?: ProjectFilesIo;
    readonly savedPrompts?: SavedPrompts;
    readonly maxPromptFrameBytes?: number;
  };
  readonly ingress: UploadIngress;
  readonly send: (message: ServerFrame) => void;
  readonly post: (message: HostMessage) => void;
  readonly log: Log;
  publishRoots(): void;
  readonly state: Pick<ConnectionState, "viewContext" | "context" | "lease" | "focusedChatId" | "rootsPresentation">;
  favoritesFor(runtime: ProjectRuntime, entry: ChatRegistryEntry): Record<string, readonly string[]>;
  /** This connection's tab identity (4C: per-tab delivery status keys). */
  readonly tabId: string;
  /** The chat this connection displays right now, "" for none. */
  refuseSend(envelope: Record<string, unknown>, reason: string): void;
  postAttachments(chatId: string): void;
  descriptorOf(draft: AttachmentDraft): AttachmentDescriptor;
  deliverSettledReceipt(tabContext: TabContext, receipt: ReceiptView): void;
  receiptOf(record: SubmissionAcceptanceRecord): ReceiptView;
  submissionIdentity(runtime: ProjectRuntime, chatId: string): SubmissionIdentity | undefined;
} & Pick<ConnectionAccess, "runSafely" | "authorizedRuntime" | "centerOf" | "entryOf">;
