// Messages refactor 3A, web app host: a message raised on a project's
// MessageCenter reaches every bound tab as message/* frames, lands in the
// renderer's bar, a dismissal travels back as message/dismiss, and the dismissed
// (key, episode) stays dismissed after the server restarts on the same state
// root. Real standalone server, real WebSockets, the shared message bar on the
// fake DOM.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UserMessage } from "../src/messages/model.js";
import { startStandalone } from "../src/server/server.js";
import { createHostMessageFeed } from "../src/webview/hostMessages.js";
import { createMessageBar } from "../src/webview/messageView.js";
import { findAll, minimalContext } from "./support/fakeDom.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";

type Runtime = Awaited<ReturnType<typeof startStandalone>>;
type Booted = { runtime: Runtime; origin: string; cookie: string; projectId: string; stop(): Promise<void> };

async function boot(root: string, configPath: string, stateDir: string, projectDir: string): Promise<Booted> {
  const runtime = await startStandalone({ port: 0, config: { kind: "path", path: configPath }, stateDir });
  const stop = async (): Promise<void> => {
    await runtime.server.shutdown();
    await runtime.dispose();
  };
  try {
    const url = new URL(runtime.url);
    const origin = url.origin;
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
    const selected = await fetch(`${origin}/api/projects/select`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ directory: projectDir }),
    });
    assert.equal(selected.status, 200);
    const { projectId } = (await selected.json()) as { projectId: string };
    return { runtime, origin, cookie, projectId, stop };
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  }
}

const isMessageFrame = (frame: Frame): boolean => frame.t === "message/set" || frame.t === "message/clear" || frame.t === "messages";

/** A tab bound to the project: sends the readiness ping and waits for its snapshot. */
async function openTab(server: Booted): Promise<{ client: WsClient; snapshot: Frame }> {
  const client = await connectClient(server.origin, server.cookie);
  try {
    client.send({ command: "webview/ready", projectId: server.projectId });
    const snapshot = await client.waitFor((frame) => frame.t === "messages", "messages snapshot");
    return { client, snapshot };
  } catch (error) {
    client.ws.close();
    throw error;
  }
}

describe("MessageCenter on the standalone server (3A)", () => {
  it("delivers to the bar, takes the dismissal back, targets one tab and survives a server restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-msg-center-"));
    const clients: WsClient[] = [];
    const stops: Array<() => Promise<void>> = [];
    try {
      const stateDir = join(root, "state");
      await mkdir(stateDir);
      const projectDir = await realpath(await mkdtemp(join(root, "project-")));
      const configPath = join(root, "agents.json");
      await writeFile(configPath, JSON.stringify({ one: { command: process.execPath, args: ["-e", "0"], displayName: "Agent One" } }));

      const first = await boot(root, configPath, stateDir, projectDir);
      stops.push(first.stop);
      const { projectId } = first;
      const center = first.runtime.server.messageCenters.forProject(projectId);
      const scope = { kind: "project", projectId } as const;
      const key = `delivery.uncertain:project:${projectId}`;

      const a = await openTab(first);
      const b = await openTab(first);
      clients.push(a.client, b.client);
      assert.deepEqual(a.snapshot.list, [], "an empty snapshot on bind");

      // The renderer: the shared bar on the fake DOM, fed like the web app's main.ts does.
      const env = minimalContext();
      const mount = env.mountPoint("bar");
      const dismissed: UserMessage[] = [];
      const bar = createMessageBar({
        mount: mount as unknown as HTMLElement,
        view: () => ({ projectId }),
        names: { project: (id) => id, chat: (id) => id, child: (_c, id) => id, field: (f) => f },
        onAction: () => undefined,
        onDismiss: (message) => {
          dismissed.push(message);
          // What the shell's onDismiss does for a host-owned entry.
          a.client.send({ command: "message/dismiss", projectId, key: message.key, ...(message.episode !== undefined ? { episode: message.episode } : {}) });
        },
        doc: env.context.document as unknown as Document,
      });
      const feed = createHostMessageFeed(bar);

      center.raise("delivery.uncertain", scope, { count: 2 }, { episode: 1 });
      await a.client.waitFor((f) => f.t === "message/set" && (f.message as UserMessage).key === key, "message/set on tab A");
      await b.client.waitFor((f) => f.t === "message/set" && (f.message as UserMessage).key === key, "message/set on tab B");
      for (const frame of a.client.frames.filter(isMessageFrame)) feed.apply(frame);
      assert.deepEqual(bar.entries().map((m) => [m.key, m.owner]), [[key, "host"]], "the message reached the bar");

      // An acting-tab-only message reaches that tab alone.
      const targetedKey = "targeted:a";
      center.raise("delivery.uncertain", scope, { count: 3 }, { key: targetedKey, targetTabId: a.client.tabId });
      await a.client.waitFor((f) => f.t === "message/set" && (f.message as UserMessage).key === targetedKey, "targeted message on tab A");
      assert.equal(b.client.frames.some((f) => f.t === "message/set" && (f.message as UserMessage).key === targetedKey), false);
      center.clear(targetedKey);
      await a.client.waitFor((f) => f.t === "message/clear" && f.key === targetedKey, "targeted clear on tab A");

      // A tab that connects later is told what is true: the snapshot.
      const late = await openTab(first);
      clients.push(late.client);
      assert.deepEqual((late.snapshot.list as UserMessage[]).map((m) => m.key), [key]);

      // The ✕ in the bar: message/dismiss travels back, the host withdraws the message for every tab.
      const dismissButton = findAll(mount.children[0]!, "mbar-dismiss")[0]!;
      dismissButton.click();
      assert.equal(dismissed.length, 1);
      await b.client.waitFor((f) => f.t === "message/clear" && f.key === key, "message/clear on tab B");
      assert.deepEqual(center.snapshot({ projectId }), []);
      bar.dispose();

      // Persisted: stop the server on the same state root and start another.
      await first.runtime.server.messageDismissals.flush();
      for (const client of clients.splice(0)) client.ws.close();
      await stops.pop()!();

      const second = await boot(root, configPath, stateDir, projectDir);
      stops.push(second.stop);
      assert.equal(second.projectId, projectId, "the same project on the same state root");
      const again = second.runtime.server.messageCenters.forProject(projectId);
      assert.equal(again.raise("delivery.uncertain", scope, { count: 2 }, { episode: 1 }), undefined, "a dismissed (key, episode) stays dismissed");
      assert.ok(again.raise("delivery.uncertain", scope, { count: 2 }, { episode: 2 }), "the next episode shows");
    } finally {
      for (const client of clients) client.ws.close();
      for (const stop of stops.reverse()) await stop().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses a message/dismiss for a foreign or unbound project and ignores forged keys", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-msg-center-"));
    let server: Booted | undefined;
    const clients: WsClient[] = [];
    try {
      const stateDir = join(root, "state");
      await mkdir(stateDir);
      const projectDir = await realpath(await mkdtemp(join(root, "project-")));
      const configPath = join(root, "agents.json");
      await writeFile(configPath, JSON.stringify({ one: { command: process.execPath, args: ["-e", "0"], displayName: "Agent One" } }));
      server = await boot(root, configPath, stateDir, projectDir);
      const center = server.runtime.server.messageCenters.forProject(server.projectId);
      const key = "keep:me";
      center.raise("connection.reconnecting", { kind: "app" }, undefined, { key });
      const tab = await openTab(server);
      clients.push(tab.client);
      assert.deepEqual((tab.snapshot.list as UserMessage[]).map((m) => m.key), [key]);
      tab.client.send({ command: "message/dismiss", projectId: "not-a-project", key });
      tab.client.send({ command: "message/dismiss", projectId: server.projectId, key: "forged" });
      tab.client.send({ command: "message/dismiss", projectId: server.projectId, key, chatId: "extra-field" });
      tab.client.send({ command: "message/dismiss", projectId: server.projectId, key });
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(center.get(key)?.key, key, "not dismissible, so it stays; no frame withdrew it");
      assert.equal(tab.client.frames.some((f) => f.t === "message/clear"), false);
    } finally {
      for (const client of clients) client.ws.close();
      await server?.stop().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});
