// Soak driver (10-02, D-01..D-03): five real ChatAggregate connections against
// the shared mock agent served by REAL child processes (spawn → transport →
// initialize → JSON-RPC stdio), driven through the REAL panel/registry
// substrate of panelHostHarness via its aggregateDeps seam.
//
// Inbound requests are observed through the production transport traffic tap
// (client->agent frames) — exact receive snapshots for the zero-RPC hard
// budget (Pattern 2) with no agent-side stderr noise in the measured timeline.
//
// Leak contract (AGENTS.md): every spawned child is pre-registered in a
// per-suite disposer and killed on ANY setup throw (startReal pattern); test
// bodies dispose in `finally`. A hang is a finding — never `--exit`.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createServer, type Socket } from "node:net";
import { client } from "@agentclientprotocol/sdk/unstable";
import { registerSessionUpdateListener } from "../../../src/protocol/sessionUpdateListener.js";
import {
  loadHostPanel,
  startChat,
  type HostHarness,
} from "../../support/panelHostHarness.js";
import { spawnAgent } from "../../../src/connection/spawn.js";
import type { SpawnedAgent } from "../../../src/connection/spawnTypes.js";
import { connectTransport, type TrafficDirection } from "../../../src/connection/transport.js";
import {
  initializeConnection,
  registerAgentRequestHandlers,
} from "../../../src/connection/connection.js";
import type { AttachmentDraft } from "../../../src/attachments/attachmentDraft.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "../../support/testInitialize.js";
import type { AcpPeer } from "../../../src/protocol/peer.js";
import { waitFor as waitForCondition } from "../../support/waitFor.js";

const AGENT_CHILD = resolve(__dirname, "agentChild.js");

/** One client->agent frame observed on a chat's live transport. */
export type SoakFrame = { method: string; requestId: number | string | null };

export async function assertNoDeferredSwitchRpc(children: SoakChild[], baseline: number[]): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  for (const [index, child] of children.entries()) {
    assert.deepEqual(child.frames.slice(baseline[index]), [], `selection sent RPC on chat ${index}`);
  }
}

export type SoakChild = {
  index: number;
  spawned: SpawnedAgent;
  /** Every client->agent frame on this chat's transports, in wire order
   * (accumulated across reconnect generations of the same chat). */
  frames: SoakFrame[];
  /** Latest session/prompt params observed on the wire. */
  promptParams?: unknown;
};

export type SoakHarness = {
  harness: HostHarness;
  chatIds: string[];
  children: SoakChild[];
  releaseStream(index: number): void;
  holdUpdates(): void;
  queuedUpdates(index: number): number;
  flushUpdates(): void;
  /** Exact snapshot of every chat's inbound frames (zero-RPC probe). */
  rxSnapshot(): string;
  /** Latest session/prompt params on chat `chatIndex`'s wire. */
  lastPromptParams(chatIndex: number): unknown;
  /** Sends the attachment-bearing soak prompt (text +
   * embedded-text + image drafts) through the real aggregate prompt path. */
  sendSoakPrompt(chatId: string): Promise<void>;
  /** Bounded poll until the chat's timeline holds >= `items` items. */
  waitForItems(chatId: string, items: number, ms?: number): Promise<void>;
  /** How many aggregate-deps factories have been invoked so far (the next
   * chat's `chatIndex`). */
  aggregateCalls(): number;
  /** Kills every spawned child (idempotent, best-effort per child). */
  dispose(): Promise<void>;
};

const PNG_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

const SOAK_TEXT = new TextEncoder().encode("soak embedded text");

function soakDrafts(i: number): AttachmentDraft[] {
  return [
    // Text file → embedded-text resource block.
    {
      id: `att-embed-${i}`,
      name: `embed${i}.txt`,
      size: SOAK_TEXT.length,
      kind: "file",
      bytes: SOAK_TEXT,
    },
    // Pasted bitmap → image block.
    {
      id: `att-img-${i}`,
      name: `shot${i}.png`,
      size: PNG_BYTES.length,
      kind: "image",
      mimeType: "image/png",
      bytes: PNG_BYTES,
    },
    // Renderer-picked local file → embedded-text resource block.
    {
      id: `att-client-${i}`,
      name: `client${i}.txt`,
      size: 14,
      kind: "file",
      bytes: new TextEncoder().encode("client file txt"),
    },
  ];
}

function recordFrame(child: SoakChild, direction: TrafficDirection, frame: string): void {
  if (direction !== "client->agent") return;
  let parsed: { method?: unknown; id?: unknown; result?: unknown };
  try {
    parsed = JSON.parse(frame);
  } catch {
    return; // a torn final diagnostic fragment is not a frame
  }
  if (typeof parsed.method !== "string") return; // responses/notifications carry no new RPC
  child.frames.push({ method: parsed.method, requestId: typeof parsed.id === "number" || typeof parsed.id === "string" ? parsed.id : null });
  if (parsed.method === "session/prompt") {
    // Full params retained separately — attachment-block assertions read them.
    child.promptParams = JSON.parse(frame).params;
  }
}

export type SoakHarnessOpts = {
  requestEvents?: import("../../../src/connection/agentRequestTypes.js").AgentRequestEvents;
  /** 10-03 (D-03 cleanup): observe/instrument the per-chat aggregate deps
   * (spawn/connection/watchdog lifetime counters, injected mid-setup
   * throws). Receives the fully-built deps object; returns the deps the
   * aggregate will use. Composed INSIDE the driver so the real-child seams
   * stay the 10-02 substrate. */
  instrument?: (
    chatIndex: number,
    deps: Partial<import("../../../src/application/chatService.js").HostAggregateDeps>,
  ) => Partial<import("../../../src/application/chatService.js").HostAggregateDeps>;
  /** 16-02 (IMG-10): inject near-cap (~2 MiB) image updates in every child's
   * soak trace (agentChild SOAK_IMAGE_HEAVY/SOAK_HEAVY_COUNT env). The count
   * is bounded by the 64 MiB chat-budget arithmetic (≤ 30 per chat). */
  imageHeavy?: boolean;
  heavyCount?: number;
  subagents?: boolean;
  onControlListening?: (port: number) => Promise<void>;
  wrapRegistry?: (registry: import("../../../src/chat/chatRegistry.js").ChatRegistry) => import("../../../src/chat/chatRegistry.js").ChatRegistry;
  onChatReady?: (index: number) => void;
};

/** Waits until `chatId`'s aggregate reports lifecycle phase `ready`. */
export async function waitForChatReady(harness: HostHarness, chatId: string, ms = 15_000): Promise<void> {
  await waitForCondition(
    () => harness.registry.get(chatId)?.chat.state().lifecycle.phase === "ready",
    () => {
      const entry = harness.registry.get(chatId);
      return entry === undefined
        ? `chat ${chatId} left the registry`
        : `chat ${chatId} stuck in ${entry.chat.state().lifecycle.phase}`;
    },
    { intervalMs: 10, timeoutMs: ms },
  );
}

/** Runs one soak body against a fresh harness and disposes it exactly once,
 * on success or failure. */
export async function withSoak(
  sizes: readonly number[],
  instrument: SoakHarnessOpts["instrument"],
  body: (s: SoakHarness) => Promise<void>,
  opts: Omit<SoakHarnessOpts, "instrument"> = {},
): Promise<void> {
  const s = await startSoakHarness(sizes, { ...opts, ...(instrument !== undefined ? { instrument } : {}) });
  try {
    await body(s);
  } finally {
    await s.dispose();
  }
}

/** Prompts every chat and waits until each timeline holds `items` items. */
export async function primeSoak(s: SoakHarness, items: number, ms?: number): Promise<void> {
  for (const chatId of s.chatIds) await s.sendSoakPrompt(chatId);
  for (const chatId of s.chatIds) await s.waitForItems(chatId, items, ms);
}

export async function startSoakHarness(
  sizes: readonly number[],
  opts?: SoakHarnessOpts,
): Promise<SoakHarness> {
  const children: SoakChild[] = [];
  const controls = new Map<number, Socket>();
  let holding = false;
  const queued: { index: number; deliver: () => void }[] = [];
  const sockets = new Set<Socket>();
  let harness: HostHarness | undefined;
  let aggregateCallCount = 0;
  const server = opts?.subagents ? createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.once("data", (data) => controls.set(Number(data.toString().trim()), socket));
  }) : undefined;
  if (server !== undefined) await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server?.address();
  const controlPort = address && typeof address !== "string" ? address.port : undefined;
  let controlClosed = false;
  const closeControl = async () => {
    if (!server || controlClosed) return;
    controlClosed = true;
    const closed = new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    for (const socket of sockets) socket.destroy();
    await closed;
  };
  try {
    if (controlPort !== undefined) await opts?.onControlListening?.(controlPort);
    harness = loadHostPanel(undefined, opts?.wrapRegistry, {
      aggregateDeps: (chatIndex) => {
        aggregateCallCount += 1;
        let child: SoakChild | undefined;
        const deps: Partial<import("../../../src/application/chatService.js").HostAggregateDeps> = {
          spawnAgent: (_agentDefinition, cwd) => {
            const spawned = spawnAgent(
              {
                command: process.execPath,
                args: [AGENT_CHILD],
                env: {
                  SOAK_ITEMS: String(sizes[chatIndex] ?? sizes[sizes.length - 1] ?? 520),
                  SOAK_SEED: String(chatIndex),
                  ...(opts?.subagents ? { SOAK_SUBAGENTS: "1", SOAK_CONTROL_PORT: String(controlPort) } : {}),
                  ...(opts?.imageHeavy
                    ? {
                        SOAK_IMAGE_HEAVY: "1",
                        SOAK_HEAVY_COUNT: String(opts.heavyCount ?? 30),
                      }
                    : {}),
                },
              },
              // The fixture's resolved cwd "/w" does not exist on disk; spawn
              // the real child from the repo root instead.
              process.cwd(),
              { baseEnv: process.env },
            );
            child = { index: chatIndex, spawned, frames: [] };
            children.push(child);
            return spawned;
          },
          createConnection: (childProc, hooks) => {
            const owner = () => child;
            const stream = connectTransport(childProc, (dir, frame) => {
              const c = owner();
              if (c !== undefined) recordFrame(c, dir, frame);
            });
            const app = registerAgentRequestHandlers(
              registerSessionUpdateListener(client({ name: "soak-driver" }), {
                onUpdate: (params) => {
                  if (holding) queued.push({ index: chatIndex, deliver: () => hooks.onUpdate(params) });
                  else hooks.onUpdate(params);
                },
              }),
              hooks,
              opts?.requestEvents,
            );
            const conn = app.connect(stream);
            return testV1Connection(conn);
          },
          initialize: (peer: AcpPeer) => peer.initialize(),
        };
        return opts?.instrument ? opts.instrument(chatIndex, deps) : deps;
      },
    });

    const activeHarness = harness;
    const chatIds: string[] = [];
    for (let i = 0; i < sizes.length; i++) {
      const chatId = await startChat(harness);
      chatIds.push(chatId);
      // Every chat's aggregate must be wired to a real child before setup
      // returns — a half-wired suite would leak on the first prompt.
      assert.ok(
        children.some((c) => c.index === i),
        `chat ${i} has no spawned child`,
      );
      // welcome/click settles before the wire handshake does — wait for the
      // aggregate to reach ready before setup returns.
      await waitForChatReady(harness, chatId);
      opts?.onChatReady?.(i);
    }

    let disposing: Promise<void> | undefined;
    const dispose = (): Promise<void> => (disposing ??= (async () => {
      for (const chatId of chatIds) {
        try {
          await activeHarness.registry.close(chatId);
        } catch {
          /* close is best-effort; the child kill below is the backstop */
        }
      }
      await Promise.allSettled(children.map((c) => c.spawned.kill()));
      activeHarness.dispose();
      await closeControl();
    })());

    return {
      harness,
      chatIds,
      children,
      holdUpdates: () => { holding = true; },
      queuedUpdates: (index) => queued.filter((update) => update.index === index).length,
      flushUpdates: () => {
        holding = false;
        for (const update of queued.splice(0)) update.deliver();
      },
      releaseStream: (index) => {
        const socket = controls.get(index);
        assert.ok(socket, `missing control connection for ${index}`);
        socket.write("release\n");
      },
      rxSnapshot: () => JSON.stringify(children.map((c) => c.frames)),
      lastPromptParams: (chatIndex: number) => {
        const c = children.filter((x) => x.index === chatIndex).at(-1);
        const params = c?.promptParams;
        assert.ok(params !== undefined, `no prompt observed on chat ${chatIndex}`);
        return params;
      },
      sendSoakPrompt: async (chatId) => {
        const i = activeHarness.registry.get(chatId)!.chat.snapshot().rev;
        await activeHarness.registry.get(chatId)!.chat.prompt(`soak turn`, soakDrafts(i));
      },
      waitForItems: (chatId, items, ms = 60_000) => waitForCondition(
        () => (activeHarness.registry.get(chatId)?.chat.snapshot().items.length ?? 0) >= items,
        () => {
          const count = activeHarness.registry.get(chatId)?.chat.snapshot().items.length ?? 0;
          return `waitForItems: ${chatId} has ${count}/${items} items`;
        },
        { intervalMs: 10, timeoutMs: ms },
      ),
      aggregateCalls: () => aggregateCallCount,
      dispose,
    };
  } catch (err) {
    if (harness) {
      await Promise.allSettled(harness.registry.all().map((entry) => harness!.registry.close(entry.chatId)));
      harness.dispose();
    }
    await Promise.allSettled(children.map((c) => c.spawned.kill()));
    await closeControl();
    throw err;
  }
}
