// Flow helpers driving the real panel harness through its public intents and
// the recorded host-message log.
import type { MockAgent, MockAgentOverrides } from "../../mocks/agent.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "../../mocks/agent.js";
import type { PermissionOption, PromptResponse, RequestPermissionResponse, ToolCallStatus, ToolKind } from "@agentclientprotocol/sdk/unstable";
import type { HostMessage } from "../../../src/wire/protocol.js";
import type { PendingInteractionCard } from "../../../src/wire/protocol.js";
import type { ChatAggregate } from "../../../src/chat/chatTypes.js";
import type { SessionBinding } from "../../../src/connection/sessionBinding.js";
import { flushTurns } from "../ticks.js";
import { createWaitFor, waitForValue, waitUntil } from "../waitFor.js";
import type { HostHarness } from "./types.js";

/** An agent that takes text files in a prompt; the default one takes none. */
export const takesFiles = (): MockAgentOverrides => ({
  initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { promptCapabilities: { embeddedContext: true } } },
});

/** Attach text files the way the composer's file picker does. */
export async function attachFiles(h: HostHarness, chatId: string, ...names: string[]): Promise<void> {
  for (const name of names) {
    await h.receive({ command: "chat/attach-client-file", chatId, name, bytesBase64: Buffer.from(`text of ${name}`).toString("base64") });
  }
}

/** 06.3-09: host-side activation — the strip's chat/focus intent is gone;
 * tests drive the same entry the overview card and palette route through. */
export async function activateChat(h: HostHarness, chatId: string): Promise<void> {
  h.panel.activateChat(chatId, "panel");
  await flushTwice();
}

/** 06.3-09: host-side close request — the strip's chat/close intent is gone;
 * routes through the SAME §10.4 guard the palette and overview cards use. */
export async function requestClose(h: HostHarness, chatId: string): Promise<void> {
  h.panel.overviewActions.closeRequest(chatId);
  await flushTwice();
}

/** 06.3-09: host-side rename — the strip's chat/rename intent is gone;
 * the shared title write the overview card menu uses. */
export async function renameConversation(h: HostHarness, chatId: string, title: string): Promise<void> {
  h.panel.overviewActions.rename(chatId, title);
  await flushTwice();
}

/** A host message posted to this webview (`message/set`). */
export type PostedMessage = {
  key: string;
  code: string;
  text: string;
  scope: { kind: string; chatId?: string; projectId?: string; field?: string };
};

const isPostedMessage = (
  post: Record<string, unknown>,
): post is Record<string, unknown> & { message: PostedMessage } =>
  post.t === "message/set" && typeof post.message === "object" && post.message !== null;

/** Every host message posted to this webview, oldest first (4F). */
export function postedMessages(h: { posts: Record<string, unknown>[] }): PostedMessage[] {
  const out: PostedMessage[] = [];
  for (const post of h.posts) if (isPostedMessage(post)) out.push(post.message);
  return out;
}

/** The keys of every `message/clear` this host published, oldest first. */
export function clearedMessageKeys(h: { posts: Record<string, unknown>[] }): string[] {
  const out: string[] = [];
  for (const post of h.posts) {
    if (post.t === "message/clear" && typeof post.key === "string") out.push(post.key);
  }
  return out;
}

/** The newest host message, optionally for one chat's own scopes only. */
export function lastPostedMessage(h: { posts: Record<string, unknown>[] }, chatId?: string): PostedMessage | undefined {
  const all = postedMessages(h);
  const scoped = chatId === undefined
    ? all
    : all.filter((m) => m.scope.chatId === chatId || m.scope.projectId !== undefined);
  return scoped[scoped.length - 1];
}

/** The newest `show-chat` view's chatId, when one exists. */
function shownChatId(posts: readonly Record<string, unknown>[]): string | undefined {
  for (let i = posts.length - 1; i >= 0; i--) {
    const post = posts[i]!;
    if (post.t === "view" && post.view === "show-chat" && typeof post.chatId === "string") return post.chatId;
  }
  return undefined;
}

/** Starts one chat through the real welcome/click flow; returns its chatId. */
export async function startChat(h: HostHarness): Promise<string> {
  // WR-04: welcome/click from the show-chat view must name the owning chat.
  const current = shownChatId(h.posts);
  await h.receive({
    command: "welcome/click",
    name: "demo-agent",
    ...(current !== undefined ? { chatId: current } : {}),
  });
  const shown = shownChatId(h.posts);
  if (shown === undefined) throw new Error("chat did not start");
  return shown;
}

/** Starts a chat and runs one scripted prompt so it has a live timeline. */
export async function startChatted(h: HostHarness): Promise<string> {
  const chatId = await startChat(h);
  await h.receive({ command: "chat/send", chatId, text: "hello" });
  return chatId;
}

export const flushTwice = flushTurns;

/** Poll a boolean predicate turn by turn on the panel harness clock. */
export const waitForTrue = createWaitFor(0, 3000, async () => { await flushTwice(); });

/** The panel-host waits shared with the other hosts: value probes resolve with
 * the first non-undefined value, truthy probes wait for their condition. */
export { waitForValue, waitUntil };

/** The registered chat aggregate for `chatId` (throws when the harness has no such chat). */
export function chatOf(h: Pick<HostHarness, "registry">, chatId: string): ChatAggregate {
  const entry = h.registry.get(chatId);
  if (entry === undefined) throw new Error(`no chat registered for ${chatId}`);
  return entry.chat;
}

/** Wait until the chat's binding reaches `state`, resolving with that binding. */
export function waitForBinding(
  h: Pick<HostHarness, "registry">,
  chatId: string,
  state: SessionBinding["state"],
): Promise<SessionBinding> {
  return waitForValue(() => {
    const binding = chatOf(h, chatId).state().binding;
    return binding.state === state ? binding : undefined;
  }, `binding ${state} for ${chatId}`);
}

/** Scripted agent: every prompt fires one session/request_permission with the
 * given options and settles the turn from the answer (or stays hung until
 * answered). */
export type PermitPromptTool = {
  toolCallId?: string;
  title?: string;
  kind?: ToolKind;
  status?: ToolCallStatus;
};

export function permitOnPrompt(options: PermissionOption[], tool: PermitPromptTool = {}) {
  const answers: RequestPermissionResponse[] = [];
  let n = 0;
  const overrides = (getMock: () => MockAgent) => ({
    prompt: () =>
      new Promise<PromptResponse>((resolve) => {
        n += 1;
        getMock()
          .requestPermission({
            sessionId: "s1",
            toolCall: {
              toolCallId: tool.toolCallId ?? `t${n}`,
              title: tool.title ?? "Run tool",
              kind: tool.kind ?? "execute",
              status: tool.status ?? "pending",
            },
            options,
          })
          .then((answer) => {
            answers.push(answer);
            resolve({ stopReason: "end_turn" });
          })
          .catch(() => resolve({ stopReason: "end_turn" }));
      }),
  });
  return { overrides, answers };
}

/** An agent whose prompt never settles: the panel's turn stays running. */
export function hangingPrompt(): MockAgentOverrides {
  return {
    prompt: () => new Promise<PromptResponse>(() => {}),
  };
}

/** Posts carrying one frame type, oldest first. */
export function postsOf(
  h: { posts: Record<string, unknown>[] },
  t: string,
): Record<string, unknown>[] {
  return h.posts.filter((p) => p.t === t);
}

/** The newest post matching `predicate` (default: any post). Accepts a
 *  harness or its raw post array. */
export function lastPost(
  hOrPosts: { posts: Record<string, unknown>[] } | readonly Record<string, unknown>[],
  predicate: (p: Record<string, unknown>) => boolean = () => true,
): Record<string, unknown> | undefined {
  const posts = Array.isArray(hOrPosts)
    ? hOrPosts
    : (hOrPosts as { posts: Record<string, unknown>[] }).posts;
  for (let i = posts.length - 1; i >= 0; i -= 1) {
    const post = posts[i]!;
    if (predicate(post)) return post;
  }
  return undefined;
}

/** The newest `view` post. */
export function lastView(h: { posts: Record<string, unknown>[] }): Record<string, unknown> | undefined {
  return lastPost(h, (p) => p.t === "view");
}

/** All host notice posts, oldest first. */
export function notices(h: { posts: Record<string, unknown>[] }): Record<string, unknown>[] {
  return postsOf(h, "notice");
}

/** The host's `interactions` frame (card list + settled audit). */
export type InteractionsPost = Extract<HostMessage, { t: "interactions" }>;

const isInteractionsPost = (
  post: Record<string, unknown>,
): post is Record<string, unknown> & InteractionsPost =>
  post.t === "interactions" && typeof post.chatId === "string" && Array.isArray(post.interactions);

/** The newest `interactions` post (card list + settled audit). */
export function lastInteractionsPost(
  h: { posts: Record<string, unknown>[] },
): InteractionsPost | undefined {
  for (let i = h.posts.length - 1; i >= 0; i -= 1) {
    const post = h.posts[i]!;
    if (isInteractionsPost(post)) return post;
  }
  return undefined;
}

/** The first pending card of the newest `interactions` post. */
export function lastInteractionCard(
  h: { posts: Record<string, unknown>[] },
): PendingInteractionCard | undefined {
  return lastInteractionsPost(h)?.interactions[0];
}

export type AttachmentPost = {
  t: "chat-attachments";
  chatId: string;
  attachments: { id: string; name?: string; size?: number; image?: boolean; error?: string }[];
  notices?: { id: string; text: string }[];
  imageUnsupported?: boolean;
} & Record<string, unknown>;

/** The newest chat-attachments push for one chat (empty list when none). */
export function lastAttachments(
  hOrPosts: { posts: Record<string, unknown>[] } | readonly Record<string, unknown>[],
  chatId: string,
): AttachmentPost {
  const posts = Array.isArray(hOrPosts) ? hOrPosts : (hOrPosts as { posts: Record<string, unknown>[] }).posts;
  for (let i = posts.length - 1; i >= 0; i -= 1) {
    const post = posts[i]!;
    if (post.t === "chat-attachments" && post.chatId === chatId) return post as AttachmentPost;
  }
  return { t: "chat-attachments", chatId, attachments: [] };
}
