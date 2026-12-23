// A tab that changes its project ends one app and starts another in the same
// document: nothing of the first may reach the second.

import { createAgentsMemory } from "../src/client/agentProjects.js";
import assert from "node:assert/strict";
import type { SocketEvents } from "../src/client/ports.js";
import { createAppScope } from "../src/webapp/appScope.js";
import { startPage, type Handover, type Page, type PageApp } from "../src/webapp/page.js";
import { settle } from "./support/ticks.js";

describe("the scope of one app", () => {
  function setup() {
    const answers: { resolve(value: { ok: boolean; status: number; json(): Promise<unknown> }): void; reject(error: Error): void }[] = [];
    const due = new Map<number, () => void>();
    const sockets: { events: SocketEvents; closed: number }[] = [];
    let handles = 0;
    const scope = createAppScope({
      http: () => new Promise((resolve, reject) => { answers.push({ resolve, reject }); }),
      timers: { now: () => 0, schedule: (_ms, run) => { due.set(++handles, run); return handles; }, cancel: handle => { due.delete(handle as number); } },
      openSocket: events => {
        const socket = { events, closed: 0 };
        sockets.push(socket);
        return { readyState: 1, send() {}, close: () => { socket.closed += 1; } };
      },
    });
    return { scope, answers, due, sockets };
  }

  it("passes everything through while the app runs", async () => {
    const t = setup();
    const log: unknown[] = [];
    void t.scope.http("/a").then(async response => { log.push(response.status, await response.json()); });
    void t.scope.http("/b").catch((error: Error) => { log.push(error.message); });
    t.answers[0]!.resolve({ ok: true, status: 200, json: async () => "body" });
    t.answers[1]!.reject(new Error("gone"));
    await settle();
    t.scope.openSocket({ message: data => { log.push(data); }, close: code => { log.push(code); } });
    t.sockets[0]!.events.message("frame");
    t.sockets[0]!.events.close(1006);
    t.scope.timers.schedule(5, () => { log.push("timer"); });
    for (const run of t.due.values()) run();
    assert.deepEqual([...log].sort(), [1006, 200, "body", "frame", "gone", "timer"].sort());
  });

  it("lets no answer, failure, body, frame or timer through after the end", async () => {
    const t = setup();
    const log: unknown[] = [];
    const note = (what: string) => () => { log.push(what); };
    void t.scope.http("/a").then(note("answer"), note("failure"));
    void t.scope.http("/b").then(note("answer"), note("failure"));
    void t.scope.http("/c").then(response => response.json()).then(note("body"), note("no body"));
    let sendBody: (value: unknown) => void = () => {};
    t.answers[2]!.resolve({ ok: true, status: 200, json: () => new Promise(resolve => { sendBody = resolve; }) });
    await settle();
    t.scope.openSocket({ message: note("frame"), close: note("close") });
    t.scope.timers.schedule(5, note("timer"));
    const target = new EventTarget();
    target.addEventListener("resize", note("event"), { signal: t.scope.signal });

    t.scope.dispose();
    t.answers[0]!.resolve({ ok: true, status: 200, json: async () => ({}) });
    t.answers[1]!.reject(new Error("late"));
    sendBody({});
    t.sockets[0]!.events.message("late");
    t.sockets[0]!.events.close(1000);
    t.scope.timers.schedule(5, note("late timer"));
    target.dispatchEvent(new Event("resize"));
    await settle();
    assert.deepEqual(log, []);
    assert.equal(t.due.size, 0);
    assert.equal(t.sockets[0]!.closed, 1);
  });

  it("cleans up once, the latest first", () => {
    const { scope } = setup();
    const log: string[] = [];
    scope.onDispose(() => { log.push(`first ${scope.disposed()}`); });
    scope.onDispose(() => { log.push("second"); });
    scope.dispose();
    scope.dispose();
    assert.deepEqual(log, ["second", "first true"]);
  });
});

const HANDOVER: Handover = { projectId: "p", name: "p", canonicalDir: "/p", groups: undefined, agents: createAgentsMemory(), recents: [], passwordLogin: false, scroll: { agents: 0, running: 0 } };

describe("the page of a tab", () => {
  function setup(options: { failsAt?: number } = {}) {
    const log: string[] = [];
    const pages: Page[] = [];
    let made = 0;
    let held: Promise<void> | undefined;
    startPage(page => {
      const id = ++made;
      if (options.failsAt === id) throw new Error("broken");
      pages.push(page);
      log.push(`create ${id}`);
      const app: PageApp = {
        start: async () => { log.push(`start ${id}`); },
        show: () => {},
        presented: async () => {},
        openChat: (projectId, chatId) => { log.push(`app ${id} opens ${projectId}/${chatId}`); },
        dispose: () => { log.push(`end ${id}`); },
      };
      return app;
    }, { hold: change => { held = change(); }, reload: () => { log.push("reload"); } });
    return { log, pages, held: () => held };
  }

  it("ends the old app before the next one starts, and a notification reaches the one that runs", async () => {
    const t = setup();
    t.pages[0]!.restart(HANDOVER);
    await t.held();
    assert.deepEqual(t.log, ["create 1", "start 1", "end 1", "create 2", "start 2"]);
    t.pages[0]!.openChat("p", "c");
    assert.equal(t.log.at(-1), "app 2 opens p/c");
  });

  it("loads the page again when the next app cannot start", async () => {
    const error = console.error;
    console.error = () => {};
    try {
      const t = setup({ failsAt: 2 });
      t.pages[0]!.restart(HANDOVER);
      await t.held();
      assert.deepEqual(t.log, ["create 1", "start 1", "end 1", "reload"]);
    } finally {
      console.error = error;
    }
  });
});
