// 48-02 (TAB-03): formal native Chromium Duplicate-versus-refresh proof.
//
// Real standalone server + the shipped browser app + Chrome for Testing.
// Test-side additions are observation only:
//   - an init script that reports, per document, a random pageNonce, the
//     navigation type, /api/stream WebSocket construct/open/close and the
//     command NAME of every outbound frame through a Playwright binding, and
//     sends `navigator.sendBeacon("/__proof/gone")` on `pagehide`;
//   - a loopback edge relay in front of the real server. Playwright cannot
//     observe either signal this proof depends on: `context.route` and the
//     `request` event never see a keepalive beacon sent from an unloading
//     document, and neither Playwright nor CDP reports the close of a socket
//     destroyed by navigation (both verified in an isolated probe before this
//     spec was written). The relay forwards every HTTP request and WebSocket
//     upgrade byte-for-byte to the real server (rewriting only Host/Origin to
//     the server's own authority), timestamps every stream connection's
//     arrival/open/close at the server edge, and answers `/__proof/gone`
//     itself with 204 — the sentinel never reaches the server.
// Stage B1 triggers Chromium's tab duplication through `chrome.tabs.duplicate`
// from a throwaway MV3 extension generated into a mkdtemp directory at
// runtime. It is NOT the tab context menu: Stage B2 is the owner's manual step,
// recorded in 48-DUPLICATION-PROOF.md.
//
// Evidence hygiene (T-48-05): samples carry booleans, counts, command names,
// navigation types and millisecond deltas only — never draft or form text,
// URLs, cookies, tokens or ids.
//
// Lifecycle (AGENTS.md, T-48-07): the server is spawned before any other
// resource; every later setup step runs inside a try whose failure path closes
// the browser and relay, kills the server and removes every temp directory
// before rethrowing.
import { expect, chromium, type BrowserContext, type Page, type TestInfo, type Worker } from "@playwright/test";
import { mkdtemp, writeFile, readFile, realpath, rm } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "../webapp/support/serverHarness";
import { openChat } from "../webapp/support/openChat";

const SMOKE_AGENT = join(process.cwd(), "test/support/installedSmokeAgent.ts");
const DRAFT = "PROOF-DRAFT";
const FORM_VALUE = "PROOF-FORM";
const IMAGE_ITEMS = 500;
const REFRESH_SAMPLES = 20;
const DUPLICATE_SAMPLES = 5;
const SETTLE_MS = 1_500;
/** Outbound commands that would submit, answer, stop or cancel work. */
const FORBIDDEN = new Set([
  "chat/send",
  "chat/permission-answer",
  "chat/elicitation-answer",
  "chat/stop",
  "chat/close-stop",
  "chat/cancel-turn",
  "overview/cancel-turn",
]);

/** Wall-clock milliseconds, the same clock the page's timeOrigin uses. */
const now = (): number => performance.timeOrigin + performance.now();
const delta = (at: number | undefined, t0: number): number | null => at === undefined ? null : Math.round((at - t0) * 10) / 10;

// A plain JS string, so the serialized init script never depends on the test
// transpiler's module rewrites or helpers.
const INSTRUMENT = `(() => {
  if (!location.protocol.startsWith("http")) return;
  const nonce = crypto.randomUUID();
  const stamp = () => performance.timeOrigin + performance.now();
  const report = (event) => { try { void window.__proofReport(Object.assign({ nonce, at: stamp() }, event)); } catch {} };
  const Native = window.WebSocket;
  class ProofWebSocket extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      this.proofStream = String(url).includes("/api/stream");
      if (this.proofStream) {
        report({ kind: "ws-construct" });
        this.addEventListener("open", () => report({ kind: "ws-open" }));
        this.addEventListener("close", () => report({ kind: "ws-close" }));
      }
    }
    send(data) {
      if (this.proofStream && typeof data === "string") {
        let command = "?";
        try { const parsed = JSON.parse(data); if (typeof parsed.command === "string") command = parsed.command; } catch {}
        report({ kind: "ws-send", command });
      }
      super.send(data);
    }
  }
  window.WebSocket = ProofWebSocket;
  report({ kind: "doc-start" });
  addEventListener("load", () => {
    const entry = performance.getEntriesByType("navigation")[0];
    report({ kind: "doc-load", navType: entry ? entry.type : "none" });
  });
  addEventListener("pagehide", () => {
    try { navigator.sendBeacon("/__proof/gone", JSON.stringify({ nonce })); } catch {}
  });
})();`;

type DocEvent = { nonce: string; kind: string; at: number; navType?: string; command?: string };
type Doc = { nonce: string; page: Page; startedAt: number; navType?: string; wsConstruct: number[]; wsOpen: number[]; wsClose: number[]; sends: { command: string; at: number }[] };
type Beacon = { nonce: string; at: number };
/** One /api/stream connection as the server edge saw it. */
type EdgeConn = { id: number; arrivedAt: number; openedAt?: number; closedAt?: number };

class Recorder {
  readonly docs = new Map<string, Doc>();
  readonly beacons: Beacon[] = [];
  readonly edge: EdgeConn[] = [];
  readonly cdpSent: { page: Page; command: string; at: number }[] = [];
  readonly lines: string[] = [];

  onEvent(page: Page, event: DocEvent): void {
    let doc = this.docs.get(event.nonce);
    if (doc === undefined) {
      doc = { nonce: event.nonce, page, startedAt: event.at, wsConstruct: [], wsOpen: [], wsClose: [], sends: [] };
      this.docs.set(event.nonce, doc);
    }
    if (event.kind === "doc-start") doc.startedAt = event.at;
    else if (event.kind === "doc-load") doc.navType = event.navType;
    else if (event.kind === "ws-construct") doc.wsConstruct.push(event.at);
    else if (event.kind === "ws-open") doc.wsOpen.push(event.at);
    else if (event.kind === "ws-close") doc.wsClose.push(event.at);
    else if (event.kind === "ws-send") doc.sends.push({ command: event.command ?? "?", at: event.at });
  }

  /** Second, independent channel for outbound frames (CDP via Playwright). */
  attach(page: Page): void {
    page.on("websocket", ws => {
      if (!ws.url().includes("/api/stream")) return;
      ws.on("framesent", event => {
        let command = "?";
        try { const parsed = JSON.parse(String(event.payload)) as { command?: unknown }; if (typeof parsed.command === "string") command = parsed.command; } catch { /* non-JSON */ }
        this.cdpSent.push({ page, command, at: now() });
      });
    });
  }

  /** Newest document observed for a page. */
  currentDoc(page: Page): Doc | undefined {
    let found: Doc | undefined;
    for (const doc of this.docs.values()) if (doc.page === page && (found === undefined || doc.startedAt > found.startedAt)) found = doc;
    return found;
  }

  openEdge(): EdgeConn[] { return this.edge.filter(c => c.closedAt === undefined); }

  /** Every outbound command either channel saw for `page` since `since`. */
  sentSince(page: Page, since: number): string[] {
    const fromPage = [...this.docs.values()].filter(d => d.page === page).flatMap(d => d.sends.filter(s => s.at >= since).map(s => s.command));
    const fromCdp = this.cdpSent.filter(s => s.page === page && s.at >= since).map(s => s.command);
    return [...fromPage, ...fromCdp];
  }

  emit(record: Record<string, unknown>): void {
    const line = JSON.stringify(record);
    if (line.includes(DRAFT) || line.includes(FORM_VALUE)) throw new Error("proof record would carry sentinel text");
    this.lines.push(line);
    console.log(`PROOF-JSONL ${line}`);
  }
}

/**
 * Loopback edge relay: forwards to the real server unchanged except for the
 * Host/Origin authority, records stream connections and absorbs the beacon.
 */
async function startEdge(upstreamPort: number, recorder: Recorder): Promise<{ port: number; close(): Promise<void> }> {
  const sockets = new Set<Socket>();
  let port = 0;
  const rewrite = (headers: IncomingHttpHeaders): IncomingHttpHeaders => {
    const out: IncomingHttpHeaders = { ...headers, host: `127.0.0.1:${upstreamPort}` };
    if (typeof headers.origin === "string") out.origin = headers.origin === `http://127.0.0.1:${port}` ? `http://127.0.0.1:${upstreamPort}` : headers.origin;
    return out;
  };
  const server: Server = createServer((req, res) => {
    if ((req.url ?? "").split("?")[0] === "/__proof/gone") {
      const at = now();
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        let nonce = "?";
        try { const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { nonce?: unknown }; if (typeof parsed.nonce === "string") nonce = parsed.nonce; } catch { /* malformed */ }
        recorder.beacons.push({ nonce, at });
        res.writeHead(204).end();
      });
      return;
    }
    const upstream = httpRequest({ host: "127.0.0.1", port: upstreamPort, method: req.method, path: req.url, headers: rewrite(req.headers) }, response => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  server.on("upgrade", (req, client: Socket, head: Buffer) => {
    const stream = (req.url ?? "").split("?")[0] === "/api/stream";
    const conn: EdgeConn | undefined = stream ? { id: recorder.edge.length + 1, arrivedAt: now() } : undefined;
    if (conn !== undefined) recorder.edge.push(conn);
    const upstream = connect(upstreamPort, "127.0.0.1");
    sockets.add(upstream);
    const done = () => {
      if (conn !== undefined) conn.closedAt ??= now();
      client.destroy();
      upstream.destroy();
      sockets.delete(upstream);
    };
    client.on("close", done); client.on("error", done);
    upstream.on("close", done); upstream.on("error", done);
    upstream.once("data", (chunk: Buffer) => { if (conn !== undefined && chunk.toString("latin1").startsWith("HTTP/1.1 101")) conn.openedAt = now(); });
    upstream.on("connect", () => {
      let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
      for (const [key, value] of Object.entries(rewrite(req.headers))) {
        if (value === undefined) continue;
        for (const item of Array.isArray(value) ? value : [value]) raw += `${key}: ${item}\r\n`;
      }
      upstream.write(`${raw}\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve()); });
  const address = server.address();
  port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    port,
    close: () => new Promise<void>(resolve => {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

type Stack = {
  context: BrowserContext;
  page: Page;
  worker: Worker;
  origin: string;
  recorder: Recorder;
  sentinel: string;
  spawned(): number;
  markers(): Promise<string[]>;
  cleanup(): Promise<void>;
};

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const formCard = (page: Page) => page.locator("#app .elicitation-card").filter({ hasText: "Agent asks" }).first();
const noteField = (page: Page) => formCard(page).locator("input[data-field-name='note']");
const agentWork = (lines: string[]) => lines.filter(l => l.startsWith("prompt-start:") || l.startsWith("elicitation-answer")).length;

async function startStack(): Promise<Stack> {
  const owned: string[] = [];
  const temp = async (prefix: string) => { const dir = await realpath(await mkdtemp(join(tmpdir(), prefix))); owned.push(dir); return dir; };
  let server: Awaited<ReturnType<typeof startServerWith>> | undefined;
  let edge: Awaited<ReturnType<typeof startEdge>> | undefined;
  let context: BrowserContext | undefined;
  const cleanup = async () => {
    try { await context?.close(); } catch { /* browser already gone */ }
    try { await edge?.close(); } catch { /* relay already closed */ }
    try { await server?.dispose(); } finally {
      for (const dir of owned) await rm(dir, { recursive: true, force: true });
    }
  };
  try {
    const configDir = await temp("acp-proof-config-");
    const project = await temp("acp-proof-project-");
    const markerPath = join(configDir, "smoke-marker.log");
    await writeFile(join(configDir, "agents.json"), JSON.stringify({
      smoke: { command: process.execPath, args: [SMOKE_AGENT], displayName: "Smoke Agent", env: { SMOKE_MARKER: markerPath } },
    }));
    server = await startServerWith({ env: { SCHALTPULT_CONFIG: join(configDir, "agents.json") } });
    const live = server;
    const recorder = new Recorder();
    const serverUrl = new URL(live.url);
    edge = await startEdge(Number(serverUrl.port), recorder);
    const appUrl = new URL(live.url);
    appUrl.port = String(edge.port);
    // Throwaway MV3 extension: only `tabs` and an idle service worker;
    // generated here, removed in cleanup, never committed or installed.
    const extension = await temp("acp-proof-ext-");
    await writeFile(join(extension, "manifest.json"), JSON.stringify({
      manifest_version: 3,
      name: "acpgui 48-02 duplicate proof",
      version: "1.0.0",
      permissions: ["tabs"],
      background: { service_worker: "worker.js" },
    }));
    await writeFile(join(extension, "worker.js"), "self.addEventListener('install', () => self.skipWaiting());\n");
    const profile = await temp("acp-proof-profile-");
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    await context.exposeBinding("__proofReport", (source, event: DocEvent) => { if (source.page) recorder.onEvent(source.page, event); });
    await context.addInitScript({ content: INSTRUMENT });
    for (const existing of context.pages()) recorder.attach(existing);
    context.on("page", page => recorder.attach(page));
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const page = context.pages()[0] ?? await context.newPage();
    // Seed through the real UI: saved project → smoke agent → long transcript
    // → one pending form (the request stays pending for the whole run).
    await openChat(page, appUrl.toString(), project);
    await composer(page).fill("bulk: proof transcript");
    await composer(page).press("Enter");
    await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(IMAGE_ITEMS, { timeout: 60_000 });
    await expect(page.locator("[data-role='composer-btn']")).toHaveText("Send", { timeout: 30_000 });
    await composer(page).fill("elicitation:form proof");
    await composer(page).press("Enter");
    await expect(formCard(page)).toBeVisible({ timeout: 30_000 });
    const sentinel = `S-${crypto.randomUUID()}`;
    await page.evaluate(value => { sessionStorage.setItem("proof.sentinel", value); window.name = value; }, sentinel);
    return {
      context, page, worker, origin: appUrl.origin, recorder, sentinel, cleanup,
      spawned: () => live.stderr().filter(line => /spawned agent/.test(line)).length,
      markers: async () => { try { return (await readFile(markerPath, "utf8")).split("\n").filter(l => l.length > 0); } catch { return []; } },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

type View = { topRow: string | null; awayFromBottom: boolean; scrollable: boolean };

async function viewport(page: Page): Promise<View> {
  return page.locator("#app [data-role='timeline']").evaluate(el => {
    const top = el.getBoundingClientRect().top;
    let topRow: string | null = null;
    for (const row of Array.from(el.querySelectorAll<HTMLElement>("[data-id]"))) {
      if (row.getBoundingClientRect().bottom > top + 1) { topRow = row.getAttribute("data-id"); break; }
    }
    const max = el.scrollHeight - el.clientHeight;
    return { topRow, awayFromBottom: max - el.scrollTop > 50, scrollable: max > 200 };
  });
}

/** Put this tab's private state in place: draft, partial form value, mid-transcript viewport. */
async function prepareTab(page: Page): Promise<View> {
  await composer(page).fill(DRAFT);
  await noteField(page).fill(FORM_VALUE);
  await page.locator("#app [data-role='timeline']").evaluate(el => { el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2); });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.waitForTimeout(250);
  return viewport(page);
}

const waitTrue = (promise: Promise<unknown>): Promise<boolean> => promise.then(() => true, () => false);

/** The app re-presented a chat: authorized, live chat, full transcript, pending form, one selected root. */
async function presented(page: Page): Promise<boolean> {
  const ok = await waitTrue(expect(page.locator("#app")).toHaveAttribute("data-state", "authorized", { timeout: 30_000 }))
    && await waitTrue(expect(page.locator("#stop-chat")).toBeVisible({ timeout: 30_000 }))
    && await waitTrue(expect(page.locator("#app .row.image img.image-frame")).toHaveCount(IMAGE_ITEMS, { timeout: 60_000 }))
    && await waitTrue(expect(formCard(page)).toBeVisible({ timeout: 15_000 }))
    && await waitTrue(expect(page.locator(".selected[data-chat-id]")).toHaveCount(1, { timeout: 15_000 }));
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))).catch(() => {});
  await page.waitForTimeout(SETTLE_MS);
  return ok;
}

type TabState = { hintChatId: string | undefined; selectedChatId: string | null; sentinel: boolean; windowName: boolean; draft: boolean; form: boolean; view: View | null };

async function tabState(page: Page, sentinel: string): Promise<TabState> {
  const storage = await page.evaluate(value => {
    let hintChatId: string | undefined;
    try { const parsed = JSON.parse(sessionStorage.getItem("schaltpult.lastChat") ?? "{}") as { chatId?: unknown }; if (typeof parsed.chatId === "string") hintChatId = parsed.chatId; } catch { /* no hint */ }
    return { hintChatId, sentinel: sessionStorage.getItem("proof.sentinel") === value, windowName: window.name === value };
  }, sentinel);
  const selected = page.locator(".selected[data-chat-id]");
  const selectedChatId = await selected.count() === 1 ? await selected.getAttribute("data-chat-id") : null;
  const draft = await composer(page).inputValue({ timeout: 2_000 }).then(v => v === DRAFT, () => false);
  const form = await noteField(page).inputValue({ timeout: 2_000 }).then(v => v === FORM_VALUE, () => false);
  const view = await viewport(page).catch(() => null);
  return { ...storage, selectedChatId, draft, form, view };
}

function attachJsonl(testInfo: TestInfo, recorder: Recorder, name: string): Promise<void> {
  return testInfo.attach(name, { body: `${recorder.lines.join("\n")}\n`, contentType: "application/x-ndjson" });
}

async function environment(stack: Stack): Promise<void> {
  const userAgent = await stack.worker.evaluate(() => navigator.userAgent);
  console.log(`PROOF-ENV ${JSON.stringify({ browserVersion: stack.context.browser()?.version() ?? null, userAgent, headless: true, channel: "chromium" })}`);
}

test("Stage A: page.reload never forks — one open stream per tab, selection-only re-presentation", async ({}, testInfo) => {
  test.setTimeout(300_000);
  const stack = await startStack();
  const { page, recorder } = stack;
  try {
    await environment(stack);
    await expect.poll(() => recorder.openEdge().length).toBe(1);
    const sourceChatId = (await tabState(page, stack.sentinel)).hintChatId;
    expect(sourceChatId).toBeTruthy();
    const failures: string[] = [];
    for (let sample = 1; sample <= REFRESH_SAMPLES; sample++) {
      const before = await prepareTab(page);
      const oldDoc = recorder.currentDoc(page);
      const oldConns = recorder.openEdge();
      const spawnedBefore = stack.spawned();
      const workBefore = agentWork(await stack.markers());
      const t0 = now();
      await page.reload();
      const ok = await presented(page);
      await expect.poll(() => oldConns.every(c => c.closedAt !== undefined), { timeout: 10_000 }).toBe(true).catch(() => {});
      const newDoc = recorder.currentDoc(page);
      const newConn = recorder.edge.find(c => c.arrivedAt >= t0);
      const oldConn = oldConns[0];
      const beacon = recorder.beacons.find(b => b.nonce === oldDoc?.nonce && b.at >= t0);
      const after = await tabState(page, stack.sentinel);
      const sent = recorder.sentSince(page, t0);
      const record = {
        stage: "A",
        sample,
        trigger: "page.reload",
        presented: ok,
        newDocument: newDoc !== undefined && newDoc.nonce !== oldDoc?.nonce,
        navType: newDoc?.navType ?? null,
        beaconFromOldDoc: beacon !== undefined,
        beaconMs: delta(beacon?.at, t0),
        oldStreamClosedMs: delta(oldConn?.closedAt, t0),
        newStreamArrivedMs: delta(newConn?.arrivedAt, t0),
        newStreamOpenedMs: delta(newConn?.openedAt, t0),
        newDocWsOpenMs: delta(newDoc?.wsOpen[0], t0),
        oldStreamOpenWhenNewArrived: oldConn?.closedAt === undefined || newConn === undefined ? null : oldConn.closedAt > newConn.arrivedAt,
        beaconBeforeNewStream: beacon === undefined || newConn === undefined ? null : beacon.at < newConn.arrivedAt,
        openStreamsAtEdge: recorder.openEdge().length,
        sessionStoragePreserved: after.sentinel,
        windowNamePreserved: after.windowName,
        selectionRestored: after.hintChatId === sourceChatId && after.selectedChatId === sourceChatId,
        draftRestored: after.draft,
        formValueRestored: after.form,
        viewportPrepared: before.scrollable && before.awayFromBottom,
        viewportRestored: before.topRow !== null && after.view?.topRow === before.topRow,
        sentCommands: [...new Set(sent)].sort(),
        forbiddenFrames: sent.filter(c => FORBIDDEN.has(c)).length,
        spawnedAgentDelta: stack.spawned() - spawnedBefore,
        agentWorkDelta: agentWork(await stack.markers()) - workBefore,
      };
      recorder.emit(record);
      if (!record.presented) failures.push(`A${sample}: not re-presented`);
      if (record.openStreamsAtEdge !== 1) failures.push(`A${sample}: ${record.openStreamsAtEdge} open streams`);
      if (record.oldStreamClosedMs === null) failures.push(`A${sample}: old stream not closed`);
      if (!record.newDocument || record.newStreamArrivedMs === null) failures.push(`A${sample}: no new document/stream`);
      if (!record.selectionRestored) failures.push(`A${sample}: selection not restored`);
      if (record.forbiddenFrames !== 0 || record.spawnedAgentDelta !== 0 || record.agentWorkDelta !== 0) failures.push(`A${sample}: submitted work`);
    }
    await attachJsonl(testInfo, recorder, "stage-a.jsonl");
    expect(failures).toEqual([]);
  } finally {
    await stack.cleanup();
  }
});

test("Stage B1: chrome.tabs.duplicate keeps the original stream, opens a distinct one and submits nothing", async ({}, testInfo) => {
  test.setTimeout(300_000);
  const stack = await startStack();
  const { page, recorder, context, worker } = stack;
  try {
    await environment(stack);
    await expect.poll(() => recorder.openEdge().length).toBe(1);
    const sourceChatId = (await tabState(page, stack.sentinel)).hintChatId;
    expect(sourceChatId).toBeTruthy();
    const failures: string[] = [];
    for (let sample = 1; sample <= DUPLICATE_SAMPLES; sample++) {
      await page.bringToFront();
      const before = await prepareTab(page);
      const sourceDoc = recorder.currentDoc(page);
      const sourceConns = recorder.openEdge();
      const spawnedBefore = stack.spawned();
      const workBefore = agentWork(await stack.markers());
      const t0 = now();
      const pageEvent = context.waitForEvent("page", { timeout: 30_000 });
      const appTabs = await worker.evaluate(async (origin: string) => {
        const tabsApi = (globalThis as unknown as { chrome: { tabs: { query(q: object): Promise<{ id?: number; url?: string }[]>; duplicate(id: number): Promise<unknown> } } }).chrome.tabs;
        const tabs = (await tabsApi.query({})).filter(tab => typeof tab.url === "string" && tab.url.startsWith(origin));
        if (tabs.length === 1 && tabs[0].id !== undefined) await tabsApi.duplicate(tabs[0].id);
        return tabs.length;
      }, stack.origin);
      expect(appTabs, "exactly one app tab is the duplication source").toBe(1);
      const duplicate = await pageEvent;
      const ok = await presented(duplicate);
      const dupDoc = recorder.currentDoc(duplicate);
      const dupConns = recorder.edge.filter(c => c.arrivedAt >= t0);
      const dupState = await tabState(duplicate, stack.sentinel);
      const sourceState = await tabState(page, stack.sentinel);
      const sent = [...recorder.sentSince(page, t0), ...recorder.sentSince(duplicate, t0)];
      const beacon = recorder.beacons.find(b => b.nonce === sourceDoc?.nonce && b.at >= t0);
      const record = {
        stage: "B1",
        sample,
        trigger: "chrome.tabs.duplicate (extension service worker)",
        presented: ok,
        distinctDocument: dupDoc !== undefined && dupDoc.nonce !== sourceDoc?.nonce,
        navType: dupDoc?.navType ?? null,
        originalStreamStillOpen: sourceConns.length === 1 && sourceConns[0].closedAt === undefined && (sourceDoc?.wsClose.length ?? 0) === 0,
        originalSameDocument: recorder.currentDoc(page)?.nonce === sourceDoc?.nonce,
        beaconFromOriginal: beacon !== undefined,
        duplicateStreamsArrived: dupConns.length,
        duplicateStreamOpenedMs: delta(dupConns[0]?.openedAt, t0),
        duplicateDocWsOpened: (dupDoc?.wsOpen.length ?? 0) > 0,
        openStreamsAtEdge: recorder.openEdge().length,
        sessionStorageCopied: dupState.sentinel,
        windowNameCopied: dupState.windowName,
        selectionEqualsSource: dupState.hintChatId === sourceChatId && dupState.selectedChatId === sourceChatId,
        draftCopied: dupState.draft,
        formValueCopied: dupState.form,
        viewportPrepared: before.scrollable && before.awayFromBottom,
        viewportCopied: before.topRow !== null && dupState.view?.topRow === before.topRow,
        sourceDraftIntact: sourceState.draft,
        sourceFormValueIntact: sourceState.form,
        sourceSelectionIntact: sourceState.selectedChatId === sourceChatId,
        // Controls: the source still holds the values the copy is compared with.
        sourceSessionStorageIntact: sourceState.sentinel,
        sourceWindowNameIntact: sourceState.windowName,
        sentCommands: [...new Set(sent)].sort(),
        forbiddenFrames: sent.filter(c => FORBIDDEN.has(c)).length,
        spawnedAgentDelta: stack.spawned() - spawnedBefore,
        agentWorkDelta: agentWork(await stack.markers()) - workBefore,
      };
      recorder.emit(record);
      if (!record.presented) failures.push(`B1-${sample}: duplicate not presented`);
      if (!record.originalStreamStillOpen || !record.originalSameDocument) failures.push(`B1-${sample}: original displaced`);
      if (record.duplicateStreamsArrived !== 1 || !record.duplicateDocWsOpened || record.openStreamsAtEdge !== 2) failures.push(`B1-${sample}: duplicate stream missing`);
      if (!record.distinctDocument) failures.push(`B1-${sample}: no distinct document`);
      if (!record.selectionEqualsSource) failures.push(`B1-${sample}: selection differs`);
      if (record.forbiddenFrames !== 0 || record.spawnedAgentDelta !== 0 || record.agentWorkDelta !== 0) failures.push(`B1-${sample}: submitted work`);
      // Harness cleanup outside the measured window: one app tab per sample.
      await duplicate.close();
      await expect.poll(() => recorder.openEdge().length, { timeout: 10_000 }).toBe(1);
    }
    await attachJsonl(testInfo, recorder, "stage-b1.jsonl");
    expect(failures).toEqual([]);
  } finally {
    await stack.cleanup();
  }
});
