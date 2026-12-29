// Shared guards of the chat composer sub-handlers (S08-F8): one place resolves
// a bound chat or a live chat and posts the unknown-chat warning.

import type { ChatApplication } from "../../application/chatApplication.js";
import type { ChatAggregate } from "../../chat/chatTypes.js";
import type { ChatRegistryEntry } from "../../chat/chatRegistry.js";
import type { Log } from "../../util/log.js";
import type { ViewChannelDeps, ViewPort } from "../channelDeps.js";
import { liveChat } from "../liveChat.js";
import type { ProjectRuntime } from "../projectTypes.js";
import type { TabContext } from "../tabContext.js";

export type ChatTarget = { readonly projectId: string; readonly chatId: string };

export type BoundChat = {
  readonly runtime: ProjectRuntime;
  readonly application: ChatApplication;
  readonly entry: ChatRegistryEntry;
  readonly tabContext: TabContext | undefined;
};

export type BoundChatWithContext = BoundChat & { readonly tabContext: TabContext };

export type BoundChatGuardCtx = {
  readonly deps: Pick<ViewChannelDeps, "projects">;
  readonly state: Pick<ViewPort["state"], "context">;
  readonly log: Log;
  authorizedRuntime(projectId: string): ProjectRuntime;
};

/** The live chat of a bound project. Missing project/application/entry — and,
 * when required, the tab context — posts the command's unknown-chat warning. */
export function requireBoundChat(
  ctx: BoundChatGuardCtx,
  command: string,
  target: ChatTarget,
  options: { readonly requireContext: true },
): BoundChatWithContext | undefined;
export function requireBoundChat(
  ctx: BoundChatGuardCtx,
  command: string,
  target: ChatTarget,
  options?: { readonly requireContext?: false },
): BoundChat | undefined;
export function requireBoundChat(
  ctx: BoundChatGuardCtx,
  command: string,
  target: ChatTarget,
  options: { readonly requireContext?: boolean } = {},
): BoundChat | undefined {
  const runtime = ctx.authorizedRuntime(target.projectId);
  const application = runtime.application();
  const entry = application?.registry.get(target.chatId);
  const tabContext = ctx.state.context;
  if (!application || !entry || (options.requireContext === true && tabContext === undefined)) {
    ctx.log.warn(`channel: ${command} for an unknown chat`);
    return undefined;
  }
  return { runtime, application, entry, tabContext };
}

/** Run `run` over the project's live chat aggregate; a missing chat warns and
 * returns `undefined` without running it. */
export function withLiveChat<T>(
  ctx: Pick<BoundChatGuardCtx, "deps" | "log">,
  command: string,
  target: ChatTarget,
  run: (chat: ChatAggregate) => T,
): T | undefined {
  const chat = liveChat(ctx.deps.projects, target.projectId, target.chatId);
  if (chat === undefined) {
    ctx.log.warn(`channel: ${command} for an unknown chat`);
    return undefined;
  }
  return run(chat);
}
