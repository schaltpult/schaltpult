import type { InteractionCapabilities } from "../webview/interactionForms.js";
import { CHAT_PRESENTATION } from "../webview/presentation.js";

type CopyText = (text: string) => Promise<"copied" | "copy-failed">;

/**
 * 54 Phase Nyquist: the browser shell's renderer capabilities are a pure,
 * testable seam. The VSIX mount shares only the presentation (CHAT_PRESENTATION).
 */
export function createWebappChatCapabilities(copyText: CopyText, saveText?: InteractionCapabilities["saveText"], newChat?: InteractionCapabilities["newChat"]): InteractionCapabilities {
  return {
    autoApprove: true,
    openLocation: true,
    sessionOptions: true,
    viewportReports: true,
    sharedQueue: true,
    hostConfirmedCopy: true,
    enableDiffViewer: true,
    ...CHAT_PRESENTATION,
    externalViewMenu: true,
    childOwnerDesignation: true,
    copyText,
    ...(saveText === undefined ? {} : { saveText }),
    ...(newChat === undefined ? {} : { newChat }),
    promptSearchKey: true,
  };
}
