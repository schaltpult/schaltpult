// Shared choreography for the failed-work real-server suites: the command
// helpers and the hold -> queued refusal -> release -> failed-row dance.
import { rm, writeFile } from "node:fs/promises";
import type { FailedServer } from "./failedServer.js";
import { launchViaConsent } from "./standaloneApi.js";
import type { Frame, WsClient } from "./wsClient.js";

export const launch = (client: WsClient, server: FailedServer, name: string): Promise<{ chatId: string }> =>
  launchViaConsent(client, server.project.projectId, name);

export const activate = (client: WsClient, server: FailedServer, chatId: string): void =>
  client.send({ command: "overview/activate", projectId: server.project.projectId, chatId });

export const send = (client: WsClient, server: FailedServer, chatId: string, text: string, actionId?: string): void =>
  client.send({
    command: "chat/send",
    projectId: server.project.projectId,
    chatId,
    text,
    ...(actionId !== undefined ? { actionId } : {}),
  });

export const rowsOf = (frame: Frame): Array<Record<string, unknown>> => (frame.rows as Array<Record<string, unknown>>) ?? [];

export const promptStarts = async (server: FailedServer): Promise<number> =>
  (await server.markerLines()).filter((line) => line.startsWith("prompt-start:")).length;

export type QueueFailedRowOptions = {
  hold: string;
  refuse: string;
  actionId: string;
  /** A tab already presenting the chat; when given, its failed-work frame is awaited. */
  presentedIn?: WsClient;
  /** Remove an existing release gate first (default true). */
  resetRelease?: boolean;
  /** Runs after the hold prompt was accepted and before the refused prompt is queued. */
  beforeRefuse?: (submitter: WsClient, holdReceipt: Frame) => void | Promise<void>;
  /** Runs after the queued refusal was accepted and before the hold is released. */
  beforeRelease?: (receipt: Frame, submitter: WsClient) => void | Promise<void>;
  /** Custom failed-work frame predicate (default: a row whose text is `refuse`). */
  failedRow?: (rows: Array<Record<string, unknown>>) => boolean;
};

export type QueuedFailedRow = {
  itemId: string;
  /** The failed-work frame observed on the submitter (or on `presentedIn`). */
  failed: Frame;
  /** The accepted receipt for the queued refusal. */
  receipt: Frame;
};

/** Sends a hold prompt, queues a refusal behind it, releases the hold, and waits for the failed row. */
export async function queueFailedRow(
  server: FailedServer,
  submitter: WsClient,
  chatId: string,
  options: QueueFailedRowOptions,
): Promise<QueuedFailedRow> {
  if (options.resetRelease !== false) await rm(server.releasePath, { force: true });
  const holdFrom = submitter.frames.length;
  send(submitter, server, chatId, options.hold);
  await server.waitForMarker((lines) => lines.includes(`prompt-start:${options.hold}`), "gated prompt delivered");
  const holdReceipt = await submitter.waitFor(
    (frame) => frame.t === "receipt" && frame.outcome === "accepted",
    "hold accepted",
    holdFrom,
  );
  await options.beforeRefuse?.(submitter, holdReceipt);

  const refuseFrom = submitter.frames.length;
  send(submitter, server, chatId, options.refuse, options.actionId);
  const receipt = await submitter.waitFor(
    (frame) => frame.t === "receipt" && frame.actionId === options.actionId && frame.outcome === "accepted",
    "queued accepted",
    refuseFrom,
  );
  await options.beforeRelease?.(receipt, submitter);

  const observer = options.presentedIn ?? submitter;
  const failedFrom = observer.frames.length;
  await writeFile(server.releasePath, "");
  await server.waitForMarker((lines) => lines.includes(`prompt-start:${options.refuse}`), "queued delivery reached the agent");
  const matches = options.failedRow ?? ((rows) => rows.some((row) => row.text === options.refuse));
  const failed = await observer.waitFor(
    (frame) => frame.t === "failed-work" && frame.chatId === chatId && matches(rowsOf(frame)),
    "failed row",
    failedFrom,
  );
  const rows = rowsOf(failed);
  const row = rows.find((candidate) => candidate.text === options.refuse) ?? rows[0]!;
  return { itemId: row.itemId as string, failed, receipt };
}
