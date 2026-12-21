// Calls the real-server suites make against a standalone server: project
// selection over HTTP and the welcome -> consent -> show-chat launch flow.
// Each helper is the body the suites used to carry as a local copy; anything
// that differed between the copies is a parameter.
import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { WsClient } from "./wsClient.js";

/** POST /api/projects/select for `directory`; answers the project id. */
export async function selectProjectId(origin: string, cookie: string, directory: string): Promise<string> {
  const response = await fetch(`${origin}/api/projects/select`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ directory }),
  });
  return (JSON.parse(await response.text()) as { projectId: string }).projectId;
}

/** Select a fresh `project-*` directory under `root`; asserts a 200 answer. */
export async function selectFreshProject<P extends { projectId: string; canonicalDir: string }>(
  origin: string,
  cookie: string,
  root: string,
): Promise<P> {
  const projectDir = await realpath(await mkdtemp(join(root, "project-")));
  const response = await fetch(`${origin}/api/projects/select`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ directory: projectDir }),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as P;
}

export type LaunchOptions = {
  /** Prefix of the waitFor labels; default `${name} `. */
  labelPrefix?: string;
  /** Send the presented chat's id with the click (an owner-scoped start from a live chat). */
  fromPresentedChat?: boolean;
};

/** Click agent `name`, accept consent, and answer the chat the host presents. */
export async function launchViaConsent(
  client: WsClient,
  projectId: string,
  name: string,
  options: LaunchOptions = {},
): Promise<{ chatId: string }> {
  const labelPrefix = options.labelPrefix ?? `${name} `;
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
  const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", `${labelPrefix}consent`, from);
  const acceptedFrom = client.frames.length;
  client.send({ command: "consent/accept", projectId, chatId: consent.chatId });
  const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", `${labelPrefix}show-chat`, acceptedFrom);
  return { chatId: chat.chatId as string };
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

/** A presented chat is not ready until its initialize lifecycle entry exists: poll diagnostics
 *  (every 50 ms, up to 10 s) for the `initialized` lifecycle entry. */
export async function waitForChatReady(client: WsClient, projectId: string): Promise<void> {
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
