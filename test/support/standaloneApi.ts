// Calls the real-server suites make against a standalone server: session
// redeem, project selection over HTTP and the welcome -> consent -> show-chat
// launch flow. Each helper is the body the suites used to carry as a local
// copy; anything that differed between the copies is a parameter.
import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import { connectClient, type ConnectOptions, type Frame, type WsClient } from "./wsClient.js";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";
import type { ProjectRuntime } from "../../src/server/projectTypes.js";

export type SelectedProject = { projectId: string; canonicalDir: string };

/** POST /api/session for one bootstrap token; resolves the `name=value` session cookie. */
export async function loginCookieForToken(origin: string, token: string): Promise<string> {
  const session = await fetch(`${origin}/api/session`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  assert.equal(session.status, 200, "session redeem");
  return session.headers.get("set-cookie")!.split(";")[0]!;
}

/** POST /api/session for the server's bootstrap token (the URL fragment);
 *  resolves the `name=value` session cookie. */
export async function loginCookie(origin: string, url: string): Promise<string> {
  return loginCookieForToken(origin, new URL(url).hash.slice(1));
}

/** POST /api/projects/select and answer the full selection (asserts a 200). */
export async function selectProject(origin: string, cookie: string, directory: string): Promise<SelectedProject> {
  const response = await fetch(`${origin}/api/projects/select`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ directory }),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as SelectedProject;
}

/** POST /api/projects/select for `directory`; answers the project id. */
export async function selectProjectId(origin: string, cookie: string, directory: string): Promise<string> {
  return (await selectProject(origin, cookie, directory)).projectId;
}

/** Select a fresh `project-*` directory under `root`; asserts a 200 answer. */
export async function selectFreshProject<P extends SelectedProject = SelectedProject>(
  origin: string,
  cookie: string,
  root: string,
): Promise<P> {
  const projectDir = await realpath(await mkdtemp(join(root, "project-")));
  return (await selectProject(origin, cookie, projectDir)) as P;
}

export type LaunchOptions = {
  /** Prefix of the waitFor labels; default `${name} `. */
  labelPrefix?: string;
  /** Send the presented chat's id with the click (an owner-scoped start from a live chat). */
  fromPresentedChat?: boolean;
  /** Wait timeout per step in ms (default: the client's own). */
  timeoutMs?: number;
  /** An already-granted launch answers show-chat straight away (no consent card). */
  acceptGranted?: boolean;
};

/** Click agent `name`, accept consent, and answer the chat the host presents.
 *  With `acceptGranted` a stored grant may skip the consent card. */
export async function launchViaConsent(
  client: WsClient,
  projectId: string,
  name: string,
  options: LaunchOptions = {},
): Promise<{ chatId: string; showChat: Frame }> {
  const labelPrefix = options.labelPrefix ?? `${name} `;
  const timeoutMs = options.timeoutMs;
  const from = client.frames.length;
  let currentChatId: unknown;
  if (options.fromPresentedChat === true) {
    // A start from a live chat is owner-scoped (the validator demands the
    // presented chatId); a first start sends none.
    const presented = client.frames.filter(frame => frame.t === "view" && frame.view === "show-chat").at(-1);
    currentChatId = presented?.chatId;
  }
  client.send({
    command: "welcome/click",
    projectId,
    name,
    ...(typeof currentChatId === "string" ? { chatId: currentChatId } : {}),
  });
  if (options.acceptGranted === true) {
    const first = await client.waitFor(
      frame => frame.t === "view" && (frame.view === "consent" || frame.view === "show-chat"),
      `${labelPrefix}launch surface`,
      from,
      timeoutMs,
    );
    if (first.view === "show-chat") return { chatId: String(first.chatId), showChat: first };
    const acceptedFrom = client.frames.length;
    client.send({ command: "consent/accept", projectId, chatId: first.chatId });
    const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", `${labelPrefix}show-chat`, acceptedFrom, timeoutMs);
    return { chatId: chat.chatId as string, showChat: chat };
  }
  const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", `${labelPrefix}consent`, from, timeoutMs);
  const acceptedFrom = client.frames.length;
  client.send({ command: "consent/accept", projectId, chatId: consent.chatId });
  const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", `${labelPrefix}show-chat`, acceptedFrom, timeoutMs);
  return { chatId: chat.chatId as string, showChat: chat };
}

/** A server fixture that can answer marker and chat-readiness waits. */
export type ReadyServer = {
  projectId: string;
  markerLines?(): Promise<string[]>;
  waitForMarker?(predicate: (lines: string[]) => boolean, label: string, timeoutMs?: number): Promise<void>;
  waitForChatReady?(chatId: string): Promise<void>;
};

export type LaunchReadyOptions = LaunchOptions & {
  /** Wait until the agent's `initialize` marker appears once more (default true when the server offers markers). */
  waitForInitialize?: boolean;
  /** Wait until the chat's aggregate reports ready (default true when the server offers it). */
  waitForChatReady?: boolean;
  /** Timeout of the marker and readiness waits in ms (default: the server's own). */
  readyTimeoutMs?: number;
};

/** `launchViaConsent`, then the agent `initialize` marker and the chat-ready
 *  aggregate check. The marker count is sampled before the click so a second
 *  launch cannot match the first launch's marker. */
export async function launchAndAwaitReady(
  client: WsClient,
  server: ReadyServer,
  name: string,
  options: LaunchReadyOptions = {},
): Promise<{ chatId: string }> {
  const initialized = options.waitForInitialize !== false && server.markerLines !== undefined && server.waitForMarker !== undefined
    ? (await server.markerLines()).filter(line => line === "initialize").length
    : undefined;
  const launched = await launchViaConsent(client, server.projectId, name, options);
  if (initialized !== undefined) {
    await server.waitForMarker!(
      lines => lines.filter(line => line === "initialize").length > initialized,
      `${name} agent initialized`,
      options.readyTimeoutMs,
    );
  }
  if (options.waitForChatReady !== false && server.waitForChatReady !== undefined) {
    await server.waitForChatReady(launched.chatId);
  }
  return launched;
}

/** Number of marker lines starting with `prefix`. */
export async function markerCount(server: { markerLines(): Promise<string[]> }, prefix: string): Promise<number> {
  return (await server.markerLines()).filter(line => line.startsWith(prefix)).length;
}

export type PromptOnceOptions = {
  actionId?: string;
  /** Timeout of the start/done marker waits in ms; default 20 000. */
  timeoutMs?: number;
};

/** Send one prompt and wait for the agent fixture to start AND finish it. */
export async function promptOnce(
  client: WsClient,
  server: { projectId: string; markerLines(): Promise<string[]>; waitForMarker(predicate: (lines: string[]) => boolean, label: string, timeoutMs?: number): Promise<void> },
  chatId: string,
  text: string,
  options: PromptOnceOptions = {},
): Promise<void> {
  const started = await markerCount(server, "prompt-start:");
  const done = (await server.markerLines()).filter(line => line === "prompt-done").length;
  client.send({
    command: "chat/send",
    projectId: server.projectId,
    chatId,
    text,
    ...(options.actionId === undefined ? {} : { actionId: options.actionId }),
  });
  const timeoutMs = options.timeoutMs ?? 20_000;
  await server.waitForMarker(lines => lines.filter(line => line.startsWith("prompt-start:")).length > started, `prompt ${text}`, timeoutMs);
  await server.waitForMarker(lines => lines.filter(line => line === "prompt-done").length > done, `prompt done ${text}`, timeoutMs);
}

export type BindOptions = { label?: string; timeoutMs?: number };

/** The validated subset of a `tab/resume` answer a direct reader needs. */
export type TabResumeReply = {
  status: "resumed" | "fresh";
  token: string;
  reason?: "unknown" | "duplicate" | "evicted";
};

function isResumeReason(value: unknown): value is NonNullable<TabResumeReply["reason"]> {
  return value === "unknown" || value === "duplicate" || value === "evicted";
}

/** Wait for the `tab/resume` answer to a `webview/ready` sent at `from` and
 *  narrow it to the frame's real fields. */
export async function waitForTabResume(
  client: Pick<WsClient, "frames" | "waitFor">,
  from: number,
  options: BindOptions = {},
): Promise<TabResumeReply> {
  const reply = await client.waitFor(frame => frame.t === "tab/resume", options.label ?? "tab/resume", from, options.timeoutMs);
  const { status, token, reason } = reply;
  if (status !== "resumed" && status !== "fresh") throw new Error(`tab/resume: unexpected status ${JSON.stringify(status)}`);
  if (typeof token !== "string") throw new Error("tab/resume: missing token");
  if (reason !== undefined && !isResumeReason(reason)) {
    throw new Error(`tab/resume: unexpected reason ${JSON.stringify(reason)}`);
  }
  return { status, token, ...(reason === undefined ? {} : { reason }) };
}

/** A token-less first bind mints a fresh tab context and answers its token. */
export async function bindFresh(
  client: WsClient,
  projectId: string,
  options: BindOptions = {},
): Promise<string> {
  const from = client.frames.length;
  client.send({ command: "webview/ready", projectId });
  const reply = await waitForTabResume(client, from, { label: "fresh tab/resume", ...options });
  assert.equal(reply.status, "fresh");
  return reply.token;
}

export type ResumeOptions = BindOptions & {
  /** Present this chat on the resumed context. */
  mountedChatId?: string;
};

/** Resume the tab context `token`; answers the `tab/resume` frame. */
export async function resumeWith(
  client: WsClient,
  projectId: string,
  token: string,
  options: ResumeOptions = {},
): Promise<TabResumeReply> {
  const from = client.frames.length;
  client.send({
    command: "webview/ready",
    projectId,
    resumeToken: token,
    ...(options.mountedChatId === undefined ? {} : { mountedChatId: options.mountedChatId }),
  });
  const reply = await waitForTabResume(client, from, { label: "resumed tab/resume", ...options });
  assert.equal(reply.status, "resumed");
  assert.equal(reply.token, token);
  return reply;
}

/** One JSON call against the standalone server's HTTP API. */
export async function apiCall<T>(
  origin: string,
  cookie: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await fetch(`${origin}${path}`, {
    method: init.method ?? "GET",
    headers: { origin, cookie, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return JSON.parse(await response.text()) as T;
}

/** Start a live chat host-side in a project (an existing grant skips consent). */
export async function startConversationHost(
  host: { server: { projects: { get(projectId: string): ProjectRuntime | undefined } } },
  projectId: string,
  name: string,
  agentDefinition: AgentDefinition,
  options: { grant?: boolean } = {},
): Promise<string> {
  const runtime = host.server.projects.get(projectId);
  assert.ok(runtime !== undefined, "the selected project runtime is live");
  if (options.grant === true) runtime.consent.grant(name, agentDefinition);
  const outcome = await runtime.application()!.service.startConversation(
    { name, agentDefinition },
    { cwdDir: runtime.canonicalDir },
  );
  assert.equal(outcome.status, "started");
  return outcome.status === "started" ? outcome.chatId : "";
}

/** A presented chat is not ready until its initialize lifecycle entry exists: poll diagnostics
 *  (every 50 ms, up to 10 s) for the `initialized` lifecycle entry. Prefer the registry
 *  check (`serverWaits.waitForChatReady`) when the fixture has the server runtime. */
export async function waitForDiagnosticsReady(client: WsClient, projectId: string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 10_000) {
    const from = client.frames.length;
    client.send({ command: "diagnostics/read", projectId });
    await new Promise<void>(resolve => setTimeout(resolve, 50));
    const snapshot = client.frames.slice(from).reverse().find(frame => frame.t === "diagnostics" && frame.projectId === projectId);
    const entries = snapshot?.entries as Array<{ kind?: string; outcome?: string }> | undefined;
    if (entries?.some(entry => entry.kind === "lifecycle" && entry.outcome === "initialized")) return;
  }
  throw new Error("timed out waiting for chat readiness");
}

export type HostSession = {
  origin: string;
  cookie: string;
  connect(options?: ConnectOptions): Promise<WsClient>;
  selectProject(directory: string): Promise<SelectedProject>;
  selectFreshProject(): Promise<SelectedProject>;
};

/** The HTTP session bootstrap every standalone suite repeated: redeem the
 *  token, then offer the cookie-bound connect and project selection. */
export async function openHostSession(runtime: { url: string; root?: string }): Promise<HostSession> {
  const url = new URL(runtime.url);
  const origin = url.origin;
  const cookie = await loginCookie(origin, url.href);
  return {
    origin,
    cookie,
    connect: (options) => connectClient(origin, cookie, options),
    selectProject: (directory) => selectProject(origin, cookie, directory),
    selectFreshProject: () => {
      assert.ok(runtime.root !== undefined, "openHostSession selectFreshProject needs the runtime root");
      return selectFreshProject(origin, cookie, runtime.root);
    },
  };
}
