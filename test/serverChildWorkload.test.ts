// 56-14 (SUB-01, G-CLOSEOUT, T-56-41): the phase-sized child workload on a
// REAL server with REAL agents. Five roots in one project each announce ten
// children with a depth-three nested branch, stream 500 items into the selected
// child while the others stream interleaved, and recreate two children. Twenty
// alternating root/child switches must complete with the expected frame and a
// p95 at most 500 ms, the agent marker gains no session or prompt line during
// the switches, and after every root stops the processes, registry, byte store
// and this connection's read states return to baseline.
//
// The one-line PHASE56_WORKLOAD JSON is the recorded G-CLOSEOUT result. Full
// EVID-03 is NOT RUN here and is not due until after every feature phase.
// Every spawned server/agent is disposed in finally (AGENTS.md).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { startStandaloneFixture } from "./support/isolatedServer.js";
import { type Frame, type WsClient } from "./support/wsClient.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { percentile } from "./support/workloadStats.js";
import { delay } from "./support/ticks.js";
import { pidsOf } from "./support/serverWaits.js";
import { navigationMarkerLines } from "./support/childServerHarness.js";
import { alive } from "./support/pids.js";

import { SUBAGENT_SMOKE_AGENT as SUBAGENT_AGENT, smokeAgentDefinition } from "./support/smokeAgents.js";
const ROOTS = 5;
const CHILDREN = 10;
const ITEMS = 500;
const SWITCHES = 20;
const P95_BUDGET_MS = 500;

type ChildRow = { childId: string; title: string; depth: number; ancestorTitles: string[] };
type Card = { chatId: string; children?: ChildRow[] };
type Server = Awaited<ReturnType<typeof workloadServer>>;

async function workloadServer() {
  const server = await startStandaloneFixture({
    port: 0,
    tmpPrefix: "acp-child-workload-",
    markerTimeoutMs: 120_000,
    agents: (_paths, markerPath) => Object.fromEntries(Array.from({ length: ROOTS }, (_, index) => {
      const name = `workload-${index + 1}`;
      return [name, smokeAgentDefinition({
        script: SUBAGENT_AGENT,
        displayName: `Workload ${index + 1}`,
        env: { SUB_MARKER: markerPath, UPLOAD_MARKER: markerPath },
      })];
    })),
  });
  return {
    runtime: server.runtime,
    origin: server.origin,
    cookie: server.cookie,
    projectId: server.projectId,
    markerLines: server.markerLines,
    waitForMarker: server.waitForMarker,
    count: (lines: readonly string[], prefix: string): number => lines.filter(line => line.startsWith(prefix)).length,
    connect: () => server.connect({ timeoutMs: 30_000 }),
    dispose: server.dispose,
  };
}

function launch(client: WsClient, server: Server, name: string): Promise<string> {
  return launchViaConsent(client, server.projectId, name, { timeoutMs: 60_000 }).then(({ chatId }) => chatId);
}

function latestCard(client: WsClient, chatId: string): Card | undefined {
  for (let index = client.frames.length - 1; index >= 0; index -= 1) {
    const frame = client.frames[index]!;
    if (frame.t !== "overview") continue;
    const cards = (frame.snapshot as { cards?: Card[] } | undefined)?.cards;
    const card = cards?.find(entry => entry.chatId === chatId);
    if (card !== undefined) return card;
  }
  return undefined;
}

describe("phase 56 child workload (real server, real agents)", () => {
  it("measures phase-sized child switch latency, zero switch RPCs and resource return", async function () {
    this.timeout(900_000);
    const server = await workloadServer();
    const launchers: WsClient[] = [];
    let client: WsClient | undefined;
    try {
      // `welcome/click` is valid only from a startable view, so each root is
      // launched by its own connection; the observer connection then presents
      // every root for the measured switches.
      const chats: string[] = [];
      for (let index = 0; index < ROOTS; index += 1) {
        const launcher = await server.connect();
        launchers.push(launcher);
        const chatId = await launch(launcher, server, `workload-${index + 1}`);
        chats.push(chatId);
        await launcher.waitFor(frame => frame.t === "turn" && frame.ready === true && frame.chatId === chatId, `root ${index + 1} ready`);
      }
      assert.equal(new Set(chats).size, ROOTS, "five distinct host-minted roots");
      client = await server.connect();

      // One workload prompt per root: ten children, one depth-three nested
      // branch, 500 items into the selected child, interleaved siblings and two
      // recreations. Every root streams concurrently.
      chats.forEach((chatId, index) =>
        launchers[index]!.send({ command: "chat/send", projectId: server.projectId, chatId, text: `child:workload:${CHILDREN}:${ITEMS}` }));
      await server.waitForMarker(lines => server.count(lines, "child-workload:streaming") >= ROOTS, "every root streaming");
      await server.waitForMarker(lines => server.count(lines, "child-workload:announced") >= ROOTS, "every root announced");

      // Every root's overview reaches ten child rows, with the nested chain.
      // The observer presents each root once to receive that root's card.
      const childIds = new Map<string, ChildRow[]>();
      for (const chatId of chats) {
        const from = client.frames.length;
        client.send({ command: "overview/activate", projectId: server.projectId, chatId });
        await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, `present ${chatId}`, from);
        const started = Date.now();
        let rows: ChildRow[] = [];
        while (Date.now() - started < 60_000) {
          rows = latestCard(client, chatId)?.children ?? [];
          if (rows.length >= CHILDREN) break;
          await delay(50);
        }
        assert.ok(rows.length >= CHILDREN, `root ${chatId} projected ${rows.length} child rows`);
        const editor = rows.find(row => row.title === "Editor");
        assert.ok(editor !== undefined && editor.depth === 3, "one depth-three nested branch is projected");
        childIds.set(chatId, rows);
      }

      // Twenty alternating root/child switches, four per root. Latency is the
      // wall time from the command to its own expected frame; no sleeps inside
      // the measured region.
      const navigationBefore = navigationMarkerLines(await server.markerLines()).length;
      const samples: number[] = [];
      const measure = async (label: string, send: () => void, predicate: (frame: Frame) => boolean): Promise<void> => {
        const from = client!.frames.length;
        const started = performance.now();
        send();
        await client!.waitFor(predicate, label, from, 30_000);
        samples.push(performance.now() - started);
      };
      // Four switches per root: root → child → root → child, so a child
      // selection always happens from its own displayed root and the next
      // root activation starts from that child view.
      for (let index = 0; index < SWITCHES; index += 1) {
        const chatId = chats[Math.floor(index / 4)]!;
        const rows = childIds.get(chatId)!;
        const step = index % 4;
        if (step === 0 || step === 2) {
          await measure(
            `activate root ${index}`,
            () => client!.send({ command: "overview/activate", projectId: server.projectId, chatId }),
            frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId,
          );
        } else {
          const child = rows[step === 1 ? 0 : 1]!;
          await measure(
            `select child ${index}`,
            () => client!.send({ command: "overview/select-child", projectId: server.projectId, chatId, childId: child.childId }),
            frame => frame.t === "view" && frame.view === "show-child" && frame.childId === child.childId,
          );
        }
      }
      const navigationAfter = navigationMarkerLines(await server.markerLines()).length;
      assert.equal(navigationAfter - navigationBefore, 0, "switches gained no session or prompt line");

      const p50 = percentile(samples, 0.5);
      const p95 = percentile(samples, 0.95);
      const max = Math.max(...samples);
      console.log(`PHASE56_WORKLOAD ${JSON.stringify({
        roots: ROOTS,
        children: CHILDREN,
        items: ITEMS,
        switches: samples.length,
        p50Ms: Math.round(p50),
        p95Ms: Math.round(p95),
        maxMs: Math.round(max),
        markerLinesGained: navigationAfter - navigationBefore,
        byteStoreSize: server.runtime.server.projects.get(server.projectId)?.bytes().size() ?? 0,
      })}`);
      assert.ok(p95 <= P95_BUDGET_MS, `switch p95 ${p95}ms exceeds ${P95_BUDGET_MS}ms`);

      // Every root completed its interleaved stream and recreation.
      await server.waitForMarker(lines => server.count(lines, "child-workload:done") >= ROOTS, "every root finished its workload");

      // The pids are recorded agent-side; every process must be gone after the
      // explicit stops and the server shutdown.
      const lines = await server.markerLines();
      const pids = pidsOf(lines);
      assert.equal(pids.length, ROOTS, `five recorded agent processes (saw ${pids.length})`);

      // `chat/stop` is valid only from the chat's own view, so each root is
      // presented and stopped explicitly; the registry must shrink each time.
      let remaining = ROOTS;
      for (const chatId of chats) {
        const from = client.frames.length;
        client.send({ command: "overview/activate", projectId: server.projectId, chatId });
        await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, `present ${chatId} to stop`, from);
        client.send({ command: "chat/stop", projectId: server.projectId, chatId });
        const stoppedAt = Date.now();
        while (Date.now() - stoppedAt < 60_000) {
          const live = server.runtime.server.projects.get(server.projectId)?.application()?.registry.all().length ?? 0;
          if (live < remaining) break;
          await delay(50);
        }
        remaining -= 1;
        assert.equal(
          server.runtime.server.projects.get(server.projectId)?.application()?.registry.all().length ?? 0,
          remaining,
          `the explicit stop retired ${chatId}`,
        );
      }

      const shutdown = await server.runtime.server.shutdown();
      assert.equal(shutdown.confirmed, true, `shutdown unconfirmed: ${JSON.stringify(shutdown)}`);
      const runtime = server.runtime.server.projects.get(server.projectId);
      assert.equal(runtime?.application()?.registry.all().length ?? 0, 0, "the project registry is empty");
      assert.equal(runtime?.bytes().size() ?? -1, 0, "the byte store returned to 0");
      const context = runtime?.tabContexts().get(client.tabId);
      for (const chatId of chats) {
        assert.equal(context?.readStates.firstUnseen(chatId), undefined, `read state for ${chatId} is pruned`);
      }

      for (const pid of pids) {
        const goneAt = Date.now();
        while (alive(pid) && Date.now() - goneAt < 10_000) await delay(50);
        assert.equal(alive(pid), false, `agent pid ${pid} is still alive`);
      }
    } finally {
      for (const launcher of launchers) launcher.ws.terminate();
      client?.ws.terminate();
      await server.dispose();
    }
  });
});

