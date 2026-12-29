// The runtime's one tab-context store. Reclamation of an evicted context
// releases its acceptance payloads and retained work.

import { createTabContextStore, type TabContextStore } from "./tabContext.js";
import type { ChatApplication } from "../application/chatApplication.js";
import type { createStoppedWorkStore } from "../application/stoppedWork.js";
import type { ByteOwnership } from "../application/byteOwnership.js";
import type { FailedWorkStore } from "../application/failedWork.js";

export type RuntimeTabContextsDeps = {
  projectId: string;
  tabContextLimits?: { maxDisconnected?: number; maxRetainedChars?: number };
  /** The runtime's application, absent until activation. */
  app(): ChatApplication | undefined;
  stoppedWork: ReturnType<typeof createStoppedWorkStore>;
  bytes: ByteOwnership;
  failedWork: FailedWorkStore;
};

export function createRuntimeTabContexts(deps: RuntimeTabContextsDeps): TabContextStore {
  const { projectId, tabContextLimits, app, stoppedWork, bytes, failedWork } = deps;
  return createTabContextStore({
    projectId,
    ...(tabContextLimits ?? {}),
    onDraft: (token, chatId, text) => app()?.service.noteDraft(chatId, token, text),
    externalChars: token => app()?.service.acceptance().pendingTextChars(token) ?? 0,
    onEvict: context => {
      app()?.service.acceptance().releaseOwner(context.token);
      for (const summary of stoppedWork.summaries(context.token)) stoppedWork.discard(context.token, summary.recordId);
      // Eviction is the existing visible context release and
      // frees only this tab's draft and retained owners.
      bytes.releaseTab(context.token);
      // Drop only this tab's outcome memo; the committed destination
      // (draft or retained record) is released by the same eviction path.
      failedWork.forgetTab(context.token);
    },
  });
}
