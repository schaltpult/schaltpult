// Pure restore-hint parsing and the `webview/ready` envelope shape, shared by
// the tab lifecycle's restore path and its reconnect handshake.

import type { KeyValueStore } from "./ports.js";
import { readResumeToken } from "./resumeToken.js";
import { readChatHint, readProjectHint } from "./tabHints.js";
import type { SwitchTarget } from "./switchTarget.js";

export type RestoreHints = {
  readonly projectId: string | undefined;
  readonly chatId: string | undefined;
  readonly token: string | undefined;
  /** A stored chat payload existed, even if no project id was resolved. */
  readonly hadChatHint: boolean;
};

/** The project hint is authoritative; a chat payload carrying a project id is
 * the fallback for tabs written before the project hint existed.
 * A switch of project outranks both: it is where the user wants to be. */
export function resolveRestoreHints(opts: {
  sessionStorage: KeyValueStore;
  lastProjectKey: string;
  lastChatKey: string;
  switchTarget: SwitchTarget | undefined;
}): RestoreHints {
  const projectHint = readProjectHint(opts.sessionStorage, opts.lastProjectKey);
  const chatHint = readChatHint(opts.sessionStorage, opts.lastChatKey);
  const target = opts.switchTarget;
  const projectId = target !== undefined ? target.projectId
    : projectHint?.projectId !== undefined ? projectHint.projectId
    : chatHint?.projectId !== undefined ? chatHint.projectId : undefined;
  const token = projectId === undefined ? undefined : readResumeToken(opts.sessionStorage, projectId);
  const chatId = projectId !== undefined && target === undefined && chatHint?.chatId !== undefined ? chatHint.chatId : undefined;
  return { projectId, chatId, token, hadChatHint: chatHint !== undefined };
}

export type ReadyEnvelopeOptions = {
  /** Restore handshake: a stored chat selection or the explicit switch target. */
  restoreChatId?: string;
  resumeToken?: string;
  /** The switch target's open fields (`openChatId` / `openChildId`). */
  open?: Record<string, unknown>;
  /** A reload is not a request for the project's latest chat. */
  reloadRestore?: boolean;
  /** Already-bound handshake: the chat the shell currently mounts. */
  mountedChatId?: string;
};

/** The one `webview/ready` envelope shape (restore and reconnect handshakes). */
export function readyEnvelope(projectId: string, opts: ReadyEnvelopeOptions): Record<string, unknown> {
  const envelope: Record<string, unknown> = { command: "webview/ready", projectId };
  if (opts.restoreChatId !== undefined) envelope.restoreChatId = opts.restoreChatId;
  if (opts.resumeToken !== undefined) envelope.resumeToken = opts.resumeToken;
  if (opts.open !== undefined) Object.assign(envelope, opts.open);
  if (opts.reloadRestore === true) envelope.reloadRestore = true;
  if (opts.mountedChatId !== undefined) envelope.mountedChatId = opts.mountedChatId;
  return envelope;
}
