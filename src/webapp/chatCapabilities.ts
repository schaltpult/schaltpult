import type { InteractionCapabilities } from "../webview/capabilities.js";

type CopyText = (text: string) => Promise<"copied" | "copy-failed">;

/**
 * 54 Phase Nyquist: the browser shell's renderer capabilities are a pure,
 * testable seam.
 */
export function createWebappChatCapabilities(copyText: CopyText, saveText?: InteractionCapabilities["saveText"], newChat?: InteractionCapabilities["newChat"], uncommitted?: InteractionCapabilities["uncommitted"], worktrees?: InteractionCapabilities["worktrees"]): InteractionCapabilities {
  return {
    autoApprove: true,
    openLocation: true,
    sessionOptions: true,
    viewportReports: true,
    sharedQueue: true,
    hostConfirmedCopy: true,
    externalViewMenu: true,
    childOwnerDesignation: true,
    copyText,
    ...(saveText === undefined ? {} : { saveText }),
    ...(newChat === undefined ? {} : { newChat }),
    ...(uncommitted === undefined ? {} : { uncommitted }),
    ...(worktrees === undefined ? {} : { worktrees }),
    promptSearchKey: true,
  };
}
