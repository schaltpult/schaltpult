// 52-01/52-03/52-04/52-05: shared real-server fixture and helpers for the
// live-health, recovery, new-session and restoration-window suites.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStandaloneFixture } from "./isolatedServer.js";
import { connectClient, type Frame, type WsClient } from "./wsClient.js";
import { launchAndAwaitReady, startConversationHost } from "./standaloneApi.js";
import { waitFor } from "./waitFor.js";
import { SMOKE_AGENT, smokeAgentDefinition } from "./smokeAgents.js";

export const THRESHOLD_SECONDS = 1;
/** The fixture stays silent this long, so the stall publishes first. */
export const PROGRESS_DELAY_MS = 4_000;

export function assertStallHealth(health: unknown): void {
  const detail = health as { thresholdSeconds: number; secondsSinceProgress: number };
  assert.equal(detail.thresholdSeconds, THRESHOLD_SECONDS);
  assert.ok(detail.secondsSinceProgress >= THRESHOLD_SECONDS, `elapsed ${detail.secondsSinceProgress}s is below the threshold`);
  assert.ok(detail.secondsSinceProgress < PROGRESS_DELAY_MS / 1000, `elapsed ${detail.secondsSinceProgress}s reached the progress delay`);
}

export const isHealth = (frame: Frame): boolean => frame.t === "turn-health";

export async function recoveryServer(extraEnv: Record<string, string> = {}) {
  let agentDefinition: ReturnType<typeof smokeAgentDefinition> | undefined;
  const server = await startStandaloneFixture({
    port: 0,
    markerTimeoutMs: 20_000,
    prepare: async paths => {
      await writeFile(join(paths.root, "settings.json"), JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: THRESHOLD_SECONDS } }));
    },
    agents: (_paths, markerPath) => {
      agentDefinition = smokeAgentDefinition({
        script: SMOKE_AGENT,
        displayName: "Stall Agent",
        env: {
          SMOKE_MARKER: markerPath,
          SMOKE_PROGRESS_DELAY_MS: String(PROGRESS_DELAY_MS),
          ...extraEnv,
        },
      });
      return { stall: agentDefinition };
    },
  });
  return {
    runtime: server.runtime,
    origin: server.origin,
    cookie: server.cookie,
    projectId: server.projectId,
    agentDefinition: agentDefinition!,
    markerLines: server.markerLines,
    waitForMarker: server.waitForMarker,
    waitForChatReady: server.waitForChatReady,
    dispose: server.dispose,
  };
}

export type Server = Awaited<ReturnType<typeof recoveryServer>>;

export async function launch(client: WsClient, server: Server): Promise<{ chatId: string }> {
  return launchAndAwaitReady(client, server, "stall", { acceptGranted: true });
}

export async function send(client: WsClient, server: Server, chatId: string, text: string): Promise<void> {
  client.send({ command: "chat/send", projectId: server.projectId, chatId, text });
}

/** A second live chat in the same project, created through the real service. */
export async function startSecondChat(server: Server): Promise<string> {
  return startConversationHost(server.runtime, server.projectId, "stall", server.agentDefinition);
}

export const restartFrame = (chatId: string, armed: boolean) => (frame: Frame): boolean =>
  frame.t === "restart" && frame.chatId === chatId && (frame.confirmRestart === true) === armed;

export const noticeFrames = (client: WsClient, from: number): Frame[] =>
  client.frames.slice(from).filter(frame => frame.t === "notice");

export const pidCount = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line.startsWith("pid:")).length;

export const promptStartCount = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;

/** Run a prompt that stays running until it is cancelled. */
export async function startRunningTurn(client: WsClient, server: Server, chatId: string): Promise<void> {
  const from = client.frames.length;
  await send(client, server, chatId, "hold this turn");
  await server.waitForMarker(lines => lines.some(line => line.startsWith("prompt-start:hold")) , "prompt start");
  // `hold` resolves only on session/cancel; the turn is running from here on.
  void from;
}

export type OverviewCard = { chatId: string; permittedActions: readonly string[] };

export function overviewCardOf(frame: Frame, chatId: string): OverviewCard | undefined {
  if (frame.t !== "overview") return undefined;
  const snapshot = frame.snapshot as { cards?: OverviewCard[] } | undefined;
  return snapshot?.cards?.find(card => card.chatId === chatId);
}

export function lastOverviewCard(client: WsClient, chatId: string): OverviewCard {
  for (const frame of [...client.frames].reverse()) {
    const card = overviewCardOf(frame, chatId);
    if (card !== undefined) return card;
  }
  throw new Error(`no overview card for ${chatId}`);
}

export const pendingNewSessionFrame = (chatId: string, confirm: boolean) => (frame: Frame): boolean =>
  frame.t === "recovery" && frame.chatId === chatId && (frame.confirmNewSession === true) === confirm;

export const sessionNewCount = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line === "session-new").length;

/** Drive the chat into the retryable restore-failed binding (offers new session). */
export async function reachRestoreFailed(client: WsClient, server: Server, chatId: string): Promise<void> {
  await startRunningTurn(client, server, chatId);
  const armed = client.frames.length;
  client.send({ command: "recovery/restart-request", projectId: server.projectId, chatId });
  await client.waitFor(restartFrame(chatId, true), "armed restart", armed);
  const from = client.frames.length;
  client.send({ command: "recovery/restart-confirm", projectId: server.projectId, chatId });
  await client.waitFor(
    frame => frame.t === "recovery" && frame.chatId === chatId && frame.kind === "restore-failed",
    "restore-failed recovery card",
    from,
  );
}

export const chatSnapshot = (chatId: string) => (frame: Frame): boolean =>
  frame.t === "snapshot" && frame.chatId === chatId;

/** Seed one settled turn so the transcript holds real rows. */
export async function seedRows(client: WsClient, server: Server, chatId: string): Promise<void> {
  const from = client.frames.length;
  await send(client, server, chatId, "seed the retained rows");
  await server.waitForMarker(lines => lines.includes("prompt-progress-delayed"), "seed turn started");
  const progress = await client.waitFor(
    frame => JSON.stringify(frame).includes("Deferred agent progress."),
    "the deferred seed progress",
    from,
  );
  await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "the seed turn settled", client.frames.indexOf(progress));
}

/** Crash the agent so the crash-row Reconnect (chat/reconnect) is reachable. */
export async function crashChat(client: WsClient, server: Server, chatId: string): Promise<void> {
  const from = client.frames.length;
  await send(client, server, chatId, "die now");
  await server.waitForMarker(lines => lines.includes("prompt-crash"), "agent crash");
  await client.waitFor(
    frame => frame.t === "op" && (frame.op as { kind?: string; item?: { type?: string } }).item?.type === "crash",
    "the crash row",
    from,
  );
}

export type TranscriptItem = { id?: unknown; type?: unknown };

/** A fresh process reports its own stderr lifecycle rows; they are not chat
 * transcript rows and never part of the duplication guarantees. */
export const chatRowIds = (snapshot: Frame): string[] =>
  (snapshot.items as TranscriptItem[])
    .filter(item => item.type !== "stderr")
    .map(item => String(item.id));

/** The live chat-row ids, read through the shipped resync snapshot. */
export async function baselineRows(client: WsClient, server: Server, chatId: string): Promise<string[]> {
  const from = client.frames.length;
  client.send({ command: "chat/resync", projectId: server.projectId, chatId });
  const snapshot = await client.waitFor(chatSnapshot(chatId), "baseline resync snapshot", from);
  // The install is one synchronous burst: snapshot first, `tab/restore` last.
  // Wait for the terminal frame too, so the episode under test is measured from
  // a quiescent baseline instead of counting this install's tail as its second.
  await client.waitFor(
    frame => frame.t === "tab/restore" && frame.chatId === chatId,
    "baseline resync tail",
    from,
  );
  return chatRowIds(snapshot);
}

export const foreignOps = (frames: Frame[]): Frame[] => frames.filter(frame =>
  frame.t === "op" && ((frame.op as { item?: { type?: unknown } }).item?.type !== "stderr"),
);

/** Ops observed BEFORE the terminal snapshot — i.e. inside the window. A
 * failure notice appended after the terminal binding is live content, not a
 * replayed row. */
export function foreignOpsBeforeSnapshot(client: WsClient, from: number, chatId: string): Frame[] {
  const frames = client.frames.slice(from);
  const index = frames.findIndex(chatSnapshot(chatId));
  const window = index < 0 ? frames : frames.slice(0, index);
  return foreignOps(window.filter(frame => frame.chatId === chatId));
}
