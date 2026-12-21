// 49-10 (D-01/D-06): the resume proof at the server edge.
//
// Stage R — a page reload sends the app's own pagehide beacon and the new
// document resumes its tab context.
// Stage D — chrome.tabs.duplicate (a runtime-generated MV3 extension, NOT the
// tab context menu) copies sessionStorage; the source stays live and the
// duplicate is a fresh context with its own token, no supersede, no new work.
//
// Real standalone server + the shipped browser app + Chrome for Testing. The
// loopback edge relay is observation only: it forwards every request and
// WebSocket upgrade unchanged (Host/Origin rewritten to the server authority)
// and timestamps /api/tab/pagehide arrivals and their status plus every
// /api/stream connection's arrival/101/close. Playwright cannot see a keepalive
// beacon sent from an unloading document nor a socket destroyed by navigation
// (48-DUPLICATION-PROOF.md:42), so the edge is the instrument.
//
// Evidence hygiene: records carry booleans, counts, command names, copy flags
// and millisecond deltas only — never draft/form text, URLs, cookies or tokens.
// Tokens are compared in memory and emitted only as "differs" booleans.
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
const REFRESH_SAMPLES = 3;
const DUPLICATE_SAMPLES = 3;
const SETTLE_MS = 1_500;
const FORBIDDEN = new Set([
  "chat/send",
  "chat/permission-answer",
  "chat/elicitation-answer",
  "chat/stop",
  "chat/close-stop",
  "chat/cancel-turn",
  "overview/cancel-turn",
]);

const now = (): number => performance.timeOrigin + performance.now();
const delta = (at: number | undefined, t0: number): number | null => at === undefined ? null : Math.round((at - t0) * 10) / 10;

// A plain JS string: the serialized init script must not depend on the test
// transpiler's module rewrites. The observer reports the app's own resume
// replies and the two 49-12 copy flags; it never changes app behaviour.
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
        this.addEventListener("message", event => {
          try {
            const frame = JSON.parse(event.data);
            if (frame && frame.t === "tab/resume") report({ kind: "resume", status: frame.status, reason: frame.reason, token: frame.token });
            if (frame && frame.t === "tab/superseded") report({ kind: "superseded" });
          } catch {}
        });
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
    const watch = () => {
      const el = document.querySelector("[data-role='message-bar']");
      if (!el) { setTimeout(watch, 50); return; }
      const check = () => {
        const value = el.querySelector(".mbar-line .mbar-text:not(.mbar-quiet)")?.textContent || "";
        if (value.includes("newer connection took over")) report({ kind: "copy", copy: "superseded" });
        if (value.includes("saved context was released")) report({ kind: "copy", copy: "evicted" });
      };
      new MutationObserver(check).observe(el, { childList: true, characterData: true, subtree: true });
      check();
    };
    watch();
  });
})();`;

type DocEvent = { nonce: string; kind: string; at: number; navType?: string; command?: string; status?: string; reason?: string; token?: string; copy?: string };
type Resume = { status: string; reason?: string; token?: string };
type Doc = {
  nonce: string;
  page: Page;
  startedAt: number;
  navType?: string;
  wsConstruct: number[];
  wsOpen: number[];
  wsClose: number[];
  sends: { command: string; at: number }[];
  resumes: Resume[];
  superseded: number;
  copies: Set<string>;
};
type Pagehide = { at: number; respondedAt?: number; status?: number };
type EdgeConn = { id: number; arrivedAt: number; openedAt?: number; closedAt?: number };

class Recorder {
  readonly docs = new Map<string, Doc>();
  readonly pagehides: Pagehide[] = [];
  readonly edge: EdgeConn[] = [];
  readonly cdpSent: { page: Page; command: string; at: number }[] = [];
  readonly lines: string[] = [];

  onEvent(page: Page, event: DocEvent): void {
    let doc = this.docs.get(event.nonce);
    if (doc === undefined) {
      doc = { nonce: event.nonce, page, startedAt: event.at, wsConstruct: [], wsOpen: [], wsClose: [], sends: [], resumes: [], superseded: 0, copies: new Set() };
      this.docs.set(event.nonce, doc);
    }
    if (event.kind === "doc-start") doc.startedAt = event.at;
    else if (event.kind === "doc-load") doc.navType = event.navType;
    else if (event.kind === "ws-construct") doc.wsConstruct.push(event.at);
    else if (event.kind === "ws-open") doc.wsOpen.push(event.at);
    else if (event.kind === "ws-close") doc.wsClose.push(event.at);
    else if (event.kind === "ws-send") doc.sends.push({ command: event.command ?? "?", at: event.at });
    else if (event.kind === "resume") doc.resumes.push({ status: event.status ?? "?", ...(event.reason === undefined ? {} : { reason: event.reason }), ...(event.token === undefined ? {} : { token: event.token }) });
    else if (event.kind === "superseded") doc.superseded += 1;
    else if (event.kind === "copy" && event.copy !== undefined) doc.copies.add(event.copy);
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

  currentDoc(page: Page): Doc | undefined {
    let found: Doc | undefined;
    for (const doc of this.docs.values()) if (doc.page === page && (found === undefined || doc.startedAt > found.startedAt)) found = doc;
    return found;
  }

  openEdge(): EdgeConn[] { return this.edge.filter(c => c.closedAt === undefined); }

  sentSince(page: Page, since: number): string[] {
    const fromPage = [...this.docs.values()].filter(d => d.page === page).flatMap(d => d.sends.filter(s => s.at >= since).map(s => s.command));
    const fromCdp = this.cdpSent.filter(s => s.page === page && s.at >= since).map(s => s.command);
    return [...fromPage, ...fromCdp];
  }

  /** Append one JSONL line. Tokens are never included; text sentinels are
   * rejected outright. */
  emit(record: Record<string, unknown>): void {
    const line = JSON.stringify(record);
    if (line.includes(DRAFT) || line.includes(FORM_VALUE)) throw new Error("proof record would carry sentinel text");
    for (const doc of this.docs.values()) {
      for (const resume of doc.resumes) {
        if (resume.token !== undefined && line.includes(resume.token)) throw new Error("proof record would carry a resume token");
      }
    }
    this.lines.push(line);
    console.log(`PROOF-JSONL ${line}`);
  }
}

/** Loopback edge relay: forwards to the real server unchanged except for the
 * Host/Origin authority, records stream connections and pagehide beacons. */
async function startEdge(upstreamPort: number, recorder: Recorder): Promise<{ port: number; close(): Promise<void> }> {
  const sockets = new Set<Socket>();
  let port = 0;
  const rewrite = (headers: IncomingHttpHeaders): IncomingHttpHeaders => {
    const out: IncomingHttpHeaders = { ...headers, host: `127.0.0.1:${upstreamPort}` };
    if (typeof headers.origin === "string") out.origin = headers.origin === `http://127.0.0.1:${port}` ? `http://127.0.0.1:${upstreamPort}` : headers.origin;
    return out;
  };
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    const beacon: Pagehide | undefined = path === "/api/tab/pagehide" ? { at: now() } : undefined;
    if (beacon !== undefined) recorder.pagehides.push(beacon);
    const upstream = httpRequest({ host: "127.0.0.1", port: upstreamPort, method: req.method, path: req.url, headers: rewrite(req.headers) }, response => {
      if (beacon !== undefined) { beacon.status = response.statusCode; beacon.respondedAt = now(); }
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    });
    upstream.on("error", () => { if (beacon !== undefined && beacon.status === undefined) beacon.status = 0; res.destroy(); });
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
  spawned(): number;
  markers(): Promise<string[]>;
  cleanup(): Promise<void>;
};

const composer = (page: Page) => page.locator("textarea[data-role='composer-input']");
const formCard = (page: Page) => page.locator("#app .elicitation-card").filter({ hasText: "Smoke elicitation form" }).first();
const noteField = (page: Page) => formCard(page).locator("input[data-field-name='note']");
const timeline = (page: Page) => page.locator("#app [data-role='timeline']");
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
    server = await startServerWith({
      env: { SCHALTPULT_CONFIG: join(configDir, "agents.json") },
      scriptArgs: ["--port", "0", "--elicit", "form"],
    });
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
      name: "acpgui 49-10 resume proof",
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
    // Seed through the real UI: saved project → smoke agent → a real transcript
    // → one pending form (the request stays pending for the whole run).
    await openChat(page, appUrl.toString(), project);
    // A long real transcript keeps the saved anchor genuinely mid-transcript,
    // so the pending form's later growth cannot legitimately move the reader.
    await composer(page).fill("bulk: resume proof");
    await composer(page).press("Enter");
    await expect(page.locator("#app .row.image img.image-frame")).toHaveCount(500, { timeout: 60_000 });
    await expect(page.locator("[data-role='composer-btn']")).toHaveText("Send", { timeout: 30_000 });
    await composer(page).fill("elicitation:form proof");
    await composer(page).press("Enter");
    await expect(formCard(page)).toBeVisible({ timeout: 30_000 });
    return {
      context, page, worker, origin: appUrl.origin, recorder, cleanup,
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
  return timeline(page).evaluate(el => {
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
  await timeline(page).evaluate(el => { el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2); });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.waitForTimeout(400);
  return viewport(page);
}

/** The row's top relative to the timeline's viewport top (px). */
async function anchorOffset(page: Page, id: string): Promise<number | null> {
  return timeline(page).evaluate((el, itemId) => {
    const row = el.querySelector(`[data-id="${CSS.escape(itemId)}"]`);
    if (row === null) return null;
    return Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top);
  }, id);
}

/** Is the row with this item id inside the timeline's visible band? */
async function rowInView(page: Page, id: string): Promise<boolean> {
  return timeline(page).evaluate((el, itemId) => {
    const row = el.querySelector(`[data-id="${CSS.escape(itemId)}"]`);
    if (row === null) return false;
    const box = row.getBoundingClientRect();
    const view = el.getBoundingClientRect();
    return box.bottom > view.top + 1 && box.top < view.bottom - 1;
  }, id);
}

const waitTrue = (promise: Promise<unknown>): Promise<boolean> => promise.then(() => true, () => false);

/** The app re-presented a chat: authorized, live chat, transcript, pending form, one selected root. */
async function presented(page: Page): Promise<boolean> {
  const ok = await waitTrue(expect(page.locator("#app")).toHaveAttribute("data-state", "authorized", { timeout: 30_000 }))
    && await waitTrue(expect(page.locator("#stop-chat")).toBeVisible({ timeout: 30_000 }))
    && await waitTrue(expect(page.locator("#app .row.image img.image-frame")).toHaveCount(500, { timeout: 60_000 }))
    && await waitTrue(expect(formCard(page)).toBeVisible({ timeout: 15_000 }))
    && await waitTrue(expect(page.locator(".selected[data-chat-id]")).toHaveCount(1, { timeout: 15_000 }));
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))).catch(() => {});
  await page.waitForTimeout(SETTLE_MS);
  return ok;
}

type TabState = { hintChatId: string | undefined; selectedChatId: string | null; draft: boolean; form: boolean; view: View | null };

async function tabState(page: Page): Promise<TabState> {
  const hintChatId = await page.evaluate(() => {
    try { const parsed = JSON.parse(sessionStorage.getItem("schaltpult.lastChat") ?? "{}") as { chatId?: unknown }; return typeof parsed.chatId === "string" ? parsed.chatId : undefined; } catch { return undefined; }
  });
  const selected = page.locator(".selected[data-chat-id]");
  const selectedChatId = await selected.count() === 1 ? await selected.getAttribute("data-chat-id") : null;
  const draft = await composer(page).inputValue({ timeout: 2_000 }).then(v => v === DRAFT, () => false);
  const form = await noteField(page).inputValue({ timeout: 2_000 }).then(v => v === FORM_VALUE, () => false);
  const view = await viewport(page).catch(() => null);
  return { hintChatId, selectedChatId, draft, form, view };
}

function attachJsonl(testInfo: TestInfo, recorder: Recorder, name: string): Promise<void> {
  return testInfo.attach(name, { body: `${recorder.lines.join("\n")}\n`, contentType: "application/x-ndjson" });
}

async function environment(stack: Stack): Promise<void> {
  const userAgent = await stack.worker.evaluate(() => navigator.userAgent);
  console.log(`PROOF-ENV ${JSON.stringify({ browserVersion: stack.context.browser()?.version() ?? null, userAgent, headless: true, channel: "chromium" })}`);
}

test("Stage R: a reload's pagehide beacon reaches the edge before the resuming stream", async ({}, testInfo) => {
  test.setTimeout(300_000);
  const stack = await startStack();
  const { page, recorder } = stack;
  try {
    await environment(stack);
    await expect.poll(() => recorder.openEdge().length).toBe(1);
    const sourceChatId = (await tabState(page)).hintChatId;
    expect(sourceChatId).toBeTruthy();
    const failures: string[] = [];
    for (let sample = 1; sample <= REFRESH_SAMPLES; sample++) {
      const before = await prepareTab(page);
      const oldDoc = recorder.currentDoc(page);
      const oldConns = recorder.openEdge();
      const spawnedBefore = stack.spawned();
      const workBefore = agentWork(await stack.markers());
      const pagehidesBefore = recorder.pagehides.length;
      const t0 = now();
      await page.reload();
      const ok = await presented(page);
      await expect.poll(() => oldConns.every(c => c.closedAt !== undefined), { timeout: 10_000 }).toBe(true).catch(() => {});
      const newDoc = recorder.currentDoc(page);
      const newConn = recorder.edge.find(c => c.arrivedAt >= t0);
      const beacon = recorder.pagehides.slice(pagehidesBefore).find(b => b.at >= t0);
      const after = await tabState(page);
      const sent = recorder.sentSince(page, t0);
      const resume = newDoc?.resumes.at(-1);

      const record = {
        stage: "R",
        sample,
        trigger: "page.reload",
        presented: ok,
        newDocument: newDoc !== undefined && newDoc.nonce !== oldDoc?.nonce,
        navType: newDoc?.navType ?? null,
        pagehideBeaconArrived: beacon !== undefined,
        pagehideStatus: beacon?.status ?? null,
        beaconMs: delta(beacon?.at, t0),
        newStreamArrivedMs: delta(newConn?.arrivedAt, t0),
        beaconBeforeNewStream: beacon === undefined || newConn === undefined ? null : beacon.at < newConn.arrivedAt,
        resumeStatus: resume?.status ?? null,
        resumeReason: resume?.reason ?? null,
        openStreamsAtEdge: recorder.openEdge().length,
        selectionRestored: after.hintChatId === sourceChatId && after.selectedChatId === sourceChatId,
        draftRestored: after.draft,
        formValueRestored: after.form,
        viewportPrepared: before.scrollable && before.awayFromBottom,
        // The saved item is restored as the reading position. Exact pixel
        // equality is not the contract (D-20 precedence, not geometry); the
        // offset is recorded so drift is visible.
        anchorInView: before.topRow === null ? false : await rowInView(page, before.topRow),
        anchorOffsetPx: before.topRow === null ? null : await anchorOffset(page, before.topRow),
        supersededCopySeen: newDoc?.copies.has("superseded") ?? false,
        evictedCopySeen: newDoc?.copies.has("evicted") ?? false,
        sentCommands: [...new Set(sent)].sort(),
        forbiddenFrames: sent.filter(c => FORBIDDEN.has(c)).length,
        spawnedAgentDelta: stack.spawned() - spawnedBefore,
        agentWorkDelta: agentWork(await stack.markers()) - workBefore,
      };
      recorder.emit(record);
      if (!record.presented) failures.push(`R${sample}: not re-presented`);
      if (!record.pagehideBeaconArrived || record.pagehideStatus !== 204) failures.push(`R${sample}: no 204 pagehide beacon`);
      if (record.beaconBeforeNewStream !== true) failures.push(`R${sample}: beacon not before the new stream`);
      if (record.resumeStatus !== "resumed") failures.push(`R${sample}: not resumed`);
      if (record.openStreamsAtEdge !== 1) failures.push(`R${sample}: ${record.openStreamsAtEdge} open streams`);
      if (!record.selectionRestored || !record.draftRestored || !record.formValueRestored) failures.push(`R${sample}: context not restored`);
      if (record.viewportPrepared && !record.anchorInView) failures.push(`R${sample}: anchor not in view`);
      if (record.forbiddenFrames !== 0 || record.spawnedAgentDelta !== 0 || record.agentWorkDelta !== 0) failures.push(`R${sample}: submitted work`);
      if (record.supersededCopySeen || record.evictedCopySeen) failures.push(`R${sample}: wrong copy`);
    }
    await attachJsonl(testInfo, recorder, "stage-r.jsonl");
    expect(failures).toEqual([]);
  } finally {
    await stack.cleanup();
  }
});

test("Stage D: chrome.tabs.duplicate stays independent — source live, duplicate fresh", async ({}, testInfo) => {
  test.setTimeout(300_000);
  const stack = await startStack();
  const { page, recorder, context, worker } = stack;
  try {
    await environment(stack);
    await expect.poll(() => recorder.openEdge().length).toBe(1);
    const sourceChatId = (await tabState(page)).hintChatId;
    expect(sourceChatId).toBeTruthy();
    const failures: string[] = [];
    for (let sample = 1; sample <= DUPLICATE_SAMPLES; sample++) {
      await page.bringToFront();
      const before = await prepareTab(page);
      const sourceDoc = recorder.currentDoc(page);
      const sourceConns = recorder.openEdge();
      const sourceToken = sourceDoc?.resumes.at(-1)?.token;
      expect(sourceToken).toBeTruthy();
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
      const dupState = await tabState(duplicate);
      const sourceState = await tabState(page);
      const sent = [...recorder.sentSince(page, t0), ...recorder.sentSince(duplicate, t0)];
      const resume = dupDoc?.resumes.at(-1);
      const record = {
        stage: "D",
        sample,
        trigger: "chrome.tabs.duplicate (extension service worker)",
        presented: ok,
        distinctDocument: dupDoc !== undefined && dupDoc.nonce !== sourceDoc?.nonce,
        navType: dupDoc?.navType ?? null,
        originalStreamStillOpen: sourceConns.length === 1 && sourceConns[0].closedAt === undefined && (sourceDoc?.wsClose.length ?? 0) === 0,
        originalSameDocument: recorder.currentDoc(page)?.nonce === sourceDoc?.nonce,
        duplicateStreamsArrived: dupConns.length,
        duplicateStreamOpenedMs: delta(dupConns[0]?.openedAt, t0),
        duplicateResumeStatus: resume?.status ?? null,
        duplicateResumeReason: resume?.reason ?? null,
        duplicateTokenDiffersFromSource: resume?.token !== undefined && resume.token !== sourceToken,
        sourceSupersededFrames: sourceDoc?.superseded ?? 0,
        duplicateSupersededFrames: dupDoc?.superseded ?? 0,
        openStreamsAtEdge: recorder.openEdge().length,
        sessionStorageCopied: (await duplicate.evaluate(() => sessionStorage.length > 0)),
        selectionEqualsSource: dupState.hintChatId === sourceChatId && dupState.selectedChatId === sourceChatId,
        sourceSelectionIntact: sourceState.selectedChatId === sourceChatId,
        sourceDraftIntact: sourceState.draft,
        sourceFormValueIntact: sourceState.form,
        viewportPrepared: before.scrollable && before.awayFromBottom,
        sourceSupersededCopySeen: sourceDoc?.copies.has("superseded") ?? false,
        sourceEvictedCopySeen: sourceDoc?.copies.has("evicted") ?? false,
        duplicateSupersededCopySeen: dupDoc?.copies.has("superseded") ?? false,
        duplicateEvictedCopySeen: dupDoc?.copies.has("evicted") ?? false,
        sentCommands: [...new Set(sent)].sort(),
        forbiddenFrames: sent.filter(c => FORBIDDEN.has(c)).length,
        spawnedAgentDelta: stack.spawned() - spawnedBefore,
        agentWorkDelta: agentWork(await stack.markers()) - workBefore,
      };
      recorder.emit(record);
      if (!record.presented) failures.push(`D${sample}: duplicate not presented`);
      if (!record.originalStreamStillOpen || !record.originalSameDocument) failures.push(`D${sample}: original displaced`);
      if (record.duplicateStreamsArrived !== 1 || record.openStreamsAtEdge !== 2) failures.push(`D${sample}: duplicate stream missing`);
      if (!record.distinctDocument) failures.push(`D${sample}: no distinct document`);
      if (record.duplicateResumeStatus !== "fresh" || record.duplicateResumeReason !== "duplicate") failures.push(`D${sample}: wrong resume branch`);
      if (!record.duplicateTokenDiffersFromSource) failures.push(`D${sample}: token not renewed`);
      if (record.sourceSupersededFrames !== 0 || record.duplicateSupersededFrames !== 0) failures.push(`D${sample}: superseded frame`);
      if (record.sourceSupersededCopySeen || record.sourceEvictedCopySeen) failures.push(`D${sample}: source shown a wrong copy`);
      if (record.duplicateSupersededCopySeen || record.duplicateEvictedCopySeen) failures.push(`D${sample}: duplicate shown a wrong copy`);
      if (record.forbiddenFrames !== 0 || record.spawnedAgentDelta !== 0 || record.agentWorkDelta !== 0) failures.push(`D${sample}: submitted work`);
      // Harness cleanup outside the measured window: one app tab per sample.
      await duplicate.close();
      await expect.poll(() => recorder.openEdge().length, { timeout: 10_000 }).toBe(1);
    }
    await attachJsonl(testInfo, recorder, "stage-d.jsonl");
    expect(failures).toEqual([]);
  } finally {
    await stack.cleanup();
  }
});
