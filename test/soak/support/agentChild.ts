// Soak mock-agent child (10-02, D-01): the shared test mock served over real
// stdio JSON-RPC in a real child process. Inbound requests are observed
// HOST-side via the transport traffic tap (see soakDriver) — the agent itself
// stays silent on stderr so nothing pollutes the timeline under measurement.
//
// Env:
//   SOAK_ITEMS — session updates streamed per prompt (default 520)
//   SOAK_SEED  — deterministic trace seed (default 0)
//   SOAK_IMAGE_HEAVY — "1" injects near-cap (~2 MiB) image updates (16-02, IMG-10)
//   SOAK_HEAVY_COUNT — near-cap images injected per chat (default 30, bounded)

// 16-02 (IMG-10) budget arithmetic: the 64 MiB per-chat image budget
// (MAX_CHAT_IMAGE_BYTES = 67_108_864) ÷ ~2 MiB near-cap images ⇒ at most ~30
// per chat (30 × 2_097_000 = 62_910_000 < 67_108_864); the ~200 bulk small
// images (70 B PNG + 173 B GIF via the existing %5 soakContentBlock cycle)
// add only ~30 KB. The heavy count is hard-capped at 30 so the executed shape
// can never overrun the chat budget.

import { Readable, Writable } from "node:stream";
import { connect } from "node:net";
import { ndJsonStream } from "@agentclientprotocol/sdk/unstable";
import {
  createMockAgent,
  soakInitializeResponse,
  soakTrace,
  soakHeavyImageBlock,
} from "../../mocks/agent.js";
import { CHILDREN, subagentSchedule } from "./subagentSchedule.js";
import { installTransportLifetime } from "../../support/fixtureLifetime.js";

installTransportLifetime();

const control = process.env.SOAK_CONTROL_PORT === undefined ? undefined : connect(Number(process.env.SOAK_CONTROL_PORT), "127.0.0.1");
let permits = 0;
let releaseBatch: (() => void) | undefined;
control?.on("connect", () => control.write(`${process.env.SOAK_SEED}\n`));
control?.on("data", (data) => {
  permits += data.toString().split("\n").length - 1;
  releaseBatch?.();
});
async function barrier(): Promise<void> {
  while (permits === 0) await new Promise<void>((resolve) => { releaseBatch = resolve; });
  releaseBatch = undefined;
  permits--;
}

const items = Number(process.env.SOAK_ITEMS ?? "520");
const seed = Number(process.env.SOAK_SEED ?? "0");
const imageHeavy = process.env.SOAK_IMAGE_HEAVY === "1";
const HEAVY_CAP = 30;
const heavyCount = Math.max(
  0,
  Math.min(HEAVY_CAP, Number(process.env.SOAK_HEAVY_COUNT ?? String(HEAVY_CAP))),
);

const mock = createMockAgent({
  initialize: soakInitializeResponse(),
  prompt: async () => {
    if (process.env.SOAK_SUBAGENTS === "1") {
      for (let i = 0; i < CHILDREN; i++) {
        mock.announceSubagent("s1", `child-${i}`, { state: { state: "running" } });
      }
      mock.announceSubagent("child-0", "nested", { state: { state: "running" } });
      const counts = Array<number>(CHILDREN + 1).fill(0);
      let emitted = 0;
      for (const index of subagentSchedule()) {
        const id = index === CHILDREN ? "nested" : `child-${index}`;
        const n = counts[index]!++;
        mock.sendChildUpdate(id, { sessionUpdate: "agent_message_chunk", messageId: `m-${n}`, content: { type: "text", text: `item-${n}` } });
        if (index === 0) mock.emitSessionUpdate("s1", { sessionUpdate: "agent_message_chunk", messageId: `root-${n}`, content: { type: "text", text: `root-item-${n}` } });
        emitted++;
        const round = emitted / (CHILDREN + 1);
        if (Number.isInteger(round) && round <= 251 && (round % 50 === 0 || round % 50 === 1 && round > 50)) {
          await barrier();
        }
        if (n % 10 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      }
      void mock.requestPermission({
        sessionId: "child-0",
        toolCall: { toolCallId: "soak-permission", title: "Soak permission" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      }).catch(() => undefined);
      return { stopReason: "end_turn" };
    }
    const updates = soakTrace(items, seed);
    // IMG-10: interleave the near-cap blocks evenly through the same trace —
    // the %5 soakContentBlock cycle keeps running untouched (all four block
    // kinds still stream, the animated-GIF slot included).
    const heavyStride = heavyCount > 0 ? Math.max(1, Math.floor(items / heavyCount)) : 0;
    const paced: typeof updates = [];
    const heavySlots = new Set<number>();
    let emitted = 0;
    for (let i = 0; i < updates.length; i++) {
      paced.push(updates[i]!);
      if (
        imageHeavy &&
        heavyStride > 0 &&
        emitted < heavyCount &&
        (i + 1) % heavyStride === 0
      ) {
        paced.push({
          sessionUpdate: "agent_message_chunk",
          messageId: `soak-heavy-${seed}-${emitted}`,
          content: soakHeavyImageBlock(seed * 1000 + emitted),
        });
        heavySlots.add(paced.length - 1);
        emitted++;
      }
    }
    for (let i = 0; i < paced.length; i++) {
      mock.emitSessionUpdate("s1", paced[i]!);
      // Pace large traces so the stdio pipe never fills unboundedly.
      if (i % 25 === 24) await new Promise<void>((resolve) => setImmediate(resolve));
      // A near-cap frame is ~2.8 MB of base64 — drain the pipe after each.
      if (imageHeavy && heavySlots.has(i)) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    return { stopReason: "end_turn" };
  },
});

const stream = ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
);
mock.app.connect(stream);
process.stdin.resume();
