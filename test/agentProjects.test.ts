// The other projects of the Agents pane, as a client keeps them.

import assert from "node:assert/strict";
import { createAgentProjects, createAgentsMemory } from "../src/client/agentProjects.js";
import type { AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import type { SocketEvents } from "../src/client/ports.js";
import type { SwitchTarget } from "../src/client/switchTarget.js";

const project = (id: string, name = id, directory = "available") => ({ id, displayName: name, canonicalDir: `/work/${id}`, directory });

describe("the other projects of the Agents pane", () => {
  function setup(listed: unknown[] = [project("a"), project("open"), project("c"), project("b")], memory = createAgentsMemory(), openId = "open") {
    const ready = { now: false };
    const sentOwn: Record<string, unknown>[] = [];
    const sockets: { events: SocketEvents; sent: Record<string, unknown>[]; closed: boolean; readyState: number }[] = [];
    const timers: { ms: number; run: () => void }[] = [];
    const opened: SwitchTarget[] = [];
    let requests = 0;
    const store = createAgentProjects({
      http: async () => { requests += 1; return { ok: true, status: 200, json: async () => ({ projects: listed }) }; },
      timers: { now: () => 0, schedule: (ms, run) => { const timer = { ms, run }; timers.push(timer); return timer; }, cancel: handle => { const at = timers.indexOf(handle as never); if (at >= 0) timers.splice(at, 1); } },
      openSocket: events => {
        const socket = { events, sent: [] as Record<string, unknown>[], closed: false, readyState: 1 };
        sockets.push(socket);
        return { get readyState() { return socket.readyState; }, send: (data: string) => { socket.sent.push(JSON.parse(data)); }, close: () => { socket.closed = true; } };
      },
      openProjectId: () => openId,
      isOwnReady: () => ready.now,
      sendOwn: message => { sentOwn.push({ ...message }); },
      memory,
      changed() {},
      opened: target => { opened.push(target); },
    });
    const say = (index: number, frame: unknown): void => sockets[index]!.events.message(JSON.stringify(frame));
    const bind = (index: number, projectId: string): void => {
      say(index, { type: "session/status", status: "authorized" });
      say(index, { t: "agents/browsing", projectId });
    };
    const agents = (index: number, label: string): void => say(index, { t: "agents", snapshot: { rows: [{ id: "agent:x", type: "agent", level: 1, label }], rev: 1, focusedRowId: null, permittedActions: ["refresh", "add"] } });
    const start = async (): Promise<void> => { store.connected(["agents-browse"]); await new Promise(resolve => setImmediate(resolve)); };
    return { store, memory, ready, sentOwn, sockets, timers, opened, say, bind, agents, start, requests: () => requests };
  }
  const row = (t: ReturnType<typeof setup>, id: string) => t.store.list().find(entry => entry.projectId === id)!;

  it("lists the other projects by name, and none for a server that cannot do it", async () => {
    const t = setup([project("z", "Alpha"), project("open"), project("y", "alpha"), project("gone", "gone", "missing")]);
    t.store.connected([]);
    assert.equal(t.requests(), 0);
    await t.start();
    assert.deepEqual(t.store.list().map(entry => [entry.projectId, entry.expanded]), [["y", false], ["z", false]]);
    assert.ok(t.store.list().every(entry => entry.directoryHint !== undefined), "the same name twice needs the directory");
    assert.equal(t.sockets.length, 0, "nothing connects before a group is expanded");
  });

  it("connects for an expanded project, counts only the frames of that project, and commands it alone", async () => {
    const t = setup();
    await t.start();
    t.store.setExpanded("a", true);
    t.say(0, { type: "session/status", status: "authorized" });
    assert.deepEqual(t.sockets[0]!.sent, [{ command: "agents/browse", browse: "a" }]);
    t.agents(0, "the list without a project");
    assert.equal(row(t, "a").snapshot, undefined);
    assert.equal(t.store.send("a", { command: "agents/refresh", agentName: "x" }), false);
    t.say(0, { t: "agents/browsing", projectId: "a" });
    t.agents(0, "of a");
    assert.equal(row(t, "a").snapshot!.rows[0]!.label, "of a");
    assert.deepEqual(row(t, "a").snapshot!.permittedActions, ["refresh"]);
    assert.equal(t.store.send("a", { command: "agents/refresh", agentName: "x" }), true);
    assert.deepEqual(t.sockets[0]!.sent.at(-1), { command: "agents/refresh", projectId: "a", agentName: "x" });
    assert.equal(t.store.send("b", { command: "agents/refresh", agentName: "x" }), false);
    t.say(0, { t: "agents/opened", projectId: "a", chatId: "chat-1" });
    assert.deepEqual(t.opened, [{ projectId: "a", chatId: "chat-1" }]);
  });

  it("closes the connection with its group and ignores what still arrives from it", async () => {
    const t = setup();
    await t.start();
    t.store.setExpanded("a", true);
    t.bind(0, "a");
    t.store.setExpanded("a", false);
    assert.equal(t.sockets[0]!.closed, true);
    t.agents(0, "late");
    t.say(0, { t: "agents/opened", projectId: "a", chatId: "late" });
    assert.equal(row(t, "a").expanded, false);
    assert.deepEqual(t.opened, []);
  });

  it("connects again with growing pauses, and follows the main connection", async () => {
    const t = setup();
    await t.start();
    t.store.setExpanded("a", true);
    t.bind(0, "a");
    t.agents(0, "first");
    t.sockets[0]!.events.close(1006);
    assert.equal(row(t, "a").problem, "Reconnecting…");
    t.timers.shift()!.run();
    t.sockets[1]!.events.close(1006);
    assert.equal(t.timers[0]!.ms, 1000);
    t.store.disconnected();
    assert.equal(t.timers.length, 0);
    assert.equal(row(t, "a").problem, "Not connected.");
    await t.start();
    t.bind(2, "a");
    t.agents(2, "again");
    assert.equal(row(t, "a").problem, undefined);
    assert.equal(row(t, "a").snapshot!.rows[0]!.label, "again");
    t.store.dispose();
    assert.equal(t.sockets[2]!.closed, true);
  });

  it("says why a project cannot be read, and reads the list once for each new project", async () => {
    const t = setup();
    await t.start();
    t.store.setExpanded("a", true);
    t.say(0, { t: "agents/browse-refused", reason: "project-missing" });
    assert.match(row(t, "a").problem!, /no longer exists/);
    t.store.noteProjects(["a", "new"]);
    t.store.noteProjects(["new"]);
    assert.equal(t.requests(), 2);
  });

  it("gives the next client the same groups, lists and folds, and expands the same agents there", async () => {
    const agent = (name: string, expanded: boolean, spinner?: true) => ({ id: `agent:${name}`, type: "agent", level: 1, label: name, agentName: name, expanded, ...(spinner ? { spinner } : {}) }) as const;
    const session = (name: string, id: string) => ({ id: `session:${name}:${id}`, type: "session", level: 2, label: id, agentName: name, cwd: "/", sessionId: id }) as const;
    const snapshot = (...rows: AgentsRowView[]) => ({ rows, rev: 1, focusedRowId: null, permittedActions: [] });
    const labels = (shown: AgentsSnapshot | undefined): string => (shown?.rows ?? []).map(entry => entry.label).join(" ");

    const first = setup();
    await first.start();
    first.store.receiveOwn(snapshot(agent("x", true), session("x", "own-1"), agent("y", false)));
    first.store.setExpanded("a", true);
    first.bind(0, "a");
    first.say(0, { t: "agents", snapshot: snapshot(agent("x", true), session("x", "a-1"), session("x", "a-2"), agent("y", true), session("y", "a-3")) });
    first.store.setExpanded("b", true);
    first.store.setExpanded("b", false);
    first.store.dispose();

    // The user goes from "open" to "a".
    const next = setup(undefined, first.memory, "a");
    assert.equal(labels(next.store.own().snapshot), "x a-1 a-2 y a-3", "there before the server says anything");
    assert.deepEqual(next.store.list().map(entry => [entry.projectId, entry.expanded, labels(entry.snapshot)]), [["b", false, ""], ["c", false, ""], ["open", true, "x own-1 y"]]);
    assert.equal(next.store.own().index, 0);
    await next.start();
    next.store.receiveOwn(snapshot(agent("x", false), agent("y", false)));
    assert.deepEqual(next.sentOwn, [], "not before the connection takes commands");
    assert.equal(labels(next.store.own().snapshot), "x a-1 a-2 y a-3");
    next.ready.now = true;
    next.store.ownReady();
    assert.deepEqual(next.sentOwn, ["x", "y"].map(agentName => ({ command: "agents/toggle-expand", agentName })));
    next.store.receiveOwn(snapshot(agent("x", true, true), agent("y", true, true)));
    assert.equal(labels(next.store.own().snapshot), "x a-1 a-2 y a-3", "the old list stays while the new one loads");
    next.store.receiveOwn(snapshot(agent("x", true), session("x", "a-9"), agent("y", true, true)));
    assert.equal(labels(next.store.own().snapshot), "x a-9 y a-3");
    // The user folds an agent that is still loading.
    assert.equal(next.store.passesOwn({ command: "agents/toggle-expand", agentName: "y" }), true);
    next.store.receiveOwn(snapshot(agent("x", true), session("x", "a-9"), agent("y", false)));
    assert.equal(labels(next.store.own().snapshot), "x a-9 y");
    assert.equal(next.sentOwn.length, 2, "nothing is expanded twice");

    // The project that was left is listed over a connection of its own.
    next.bind(0, "open");
    next.say(0, { t: "agents", snapshot: snapshot(agent("x", false), agent("y", false)) });
    assert.deepEqual(next.sockets[0]!.sent.at(-1), { command: "agents/toggle-expand", projectId: "open", agentName: "x" });
    assert.equal(labels(row(next, "open").snapshot), "x own-1 y");
    const revs = [row(next, "open").snapshot!.rev];
    next.say(0, { t: "agents", snapshot: { ...snapshot(agent("y", false)), rev: 1 } });
    revs.push(row(next, "open").snapshot!.rev);
    assert.ok(revs[1]! > revs[0]!, "a pane ignores a list that does not count up");
    assert.equal(labels(row(next, "open").snapshot), "y", "an agent that is gone does not stay");
  });

  it("does not ask the server when the user folds an agent that is not expanded there yet", () => {
    const t = setup();
    t.memory.places.set("open", { unfolded: true, snapshot: { rev: 1, focusedRowId: null, rows: [{ id: "agent:x", type: "agent", level: 1, label: "x", agentName: "x", expanded: true }] } });
    const next = setup(undefined, t.memory);
    next.store.receiveOwn({ rev: 1, focusedRowId: null, rows: [{ id: "agent:x", type: "agent", level: 1, label: "x", agentName: "x", expanded: false }] });
    assert.equal(next.store.passesOwn({ command: "agents/toggle-expand", agentName: "x" }), false);
    assert.equal(next.store.own().snapshot!.rows[0]!.expanded, false);
    next.ready.now = true;
    next.store.ownReady();
    assert.deepEqual(next.sentOwn, []);
  });

  it("loads as many pages again as the user had, and stops at a failure", () => {
    const rows = (sessions: number, ...rest: Partial<AgentsRowView>[]): AgentsSnapshot => ({ rev: 1, focusedRowId: null, rows: [
      { id: "agent:x", type: "agent", level: 1, label: "x", agentName: "x", expanded: true },
      ...Array.from({ length: sessions }, (_, at): AgentsRowView => ({ id: `session:${at}`, type: "session", level: 2, label: `s${at}`, agentName: "x" })),
      ...rest.map((row, at): AgentsRowView => ({ id: `rest:${at}`, type: "hint", level: 2, label: "", ...row })),
    ] });
    const more = { type: "load-more" } as const;
    for (const failure of [false, true]) {
      const t = setup();
      t.memory.places.set("open", { unfolded: true, snapshot: rows(5, more) });
      const next = setup(undefined, t.memory);
      const count = (): number => next.store.own().snapshot!.rows.filter(entry => entry.type === "session").length;
      next.ready.now = true;
      next.store.receiveOwn(rows(2, more));
      next.store.receiveOwn(rows(2, more));
      const open = { agentName: "x", cwd: "/", sessionId: "s4" };
      assert.equal(next.store.passesOwn({ command: "agents/open-session", ...open }), false, "waits until the server lists it");
      assert.deepEqual(next.sentOwn, [{ command: "agents/load-more", agentName: "x" }]);
      assert.equal(count(), 5);
      next.store.receiveOwn(failure ? rows(2, { commandHint: "schaltpult.refreshSessions" }, more) : rows(4, more));
      assert.equal(count(), failure ? 2 : 5);
      assert.equal(next.sentOwn.length, 2);
      next.store.receiveOwn(rows(6, more));
      assert.equal(count(), 6);
      assert.equal(next.sentOwn.length, failure ? 2 : 3);
      assert.deepEqual(next.sentOwn.at(-1), { command: "agents/open-session", ...open });
    }
  });

  it("gives up on pages that bring no session, and sends what waited", () => {
    const rows = (sessions: number, more: Partial<AgentsRowView>): AgentsSnapshot => ({ rev: 1, focusedRowId: null, rows: [
      { id: "agent:x", type: "agent", level: 1, label: "x", agentName: "x", expanded: true },
      ...Array.from({ length: sessions }, (_, at): AgentsRowView => ({ id: `session:${at}`, type: "session", level: 2, label: `s${at}`, agentName: "x" })),
      { id: "agent:x:load-more", type: "load-more", level: 2, label: "Load more…", agentName: "x", ...more },
    ] });
    const loading = { label: "Loading more…" };
    const open = { agentName: "x", cwd: "/", sessionId: "s4" };
    const begin = () => {
      const t = setup();
      t.memory.places.set("open", { unfolded: true, snapshot: rows(5, {}) });
      const next = setup(undefined, t.memory);
      next.ready.now = true;
      next.store.receiveOwn(rows(2, {}));
      assert.equal(next.store.passesOwn({ command: "agents/open-session", ...open }), false);
      return { ...next, count: () => next.store.own().snapshot!.rows.filter(entry => entry.type === "session").length };
    };
    const page = { command: "agents/load-more", agentName: "x" };

    const empty = begin();
    for (let asked = 1; asked <= 3; asked++) {
      // The same rows again before the page is on its way decide nothing.
      empty.store.receiveOwn(rows(2, {}));
      empty.store.receiveOwn(rows(2, loading));
      empty.store.receiveOwn(rows(2, loading));
      assert.deepEqual(empty.sentOwn, Array.from({ length: asked }, () => page));
      assert.equal(empty.count(), 5);
      empty.store.receiveOwn(rows(2, {}));
    }
    assert.equal(empty.count(), 2);
    assert.deepEqual(empty.sentOwn, [page, page, page, { command: "agents/open-session", ...open }]);
    assert.equal(empty.store.passesOwn({ command: "agents/open-session", ...open }), true);

    const found = begin();
    found.store.receiveOwn(rows(2, loading));
    found.store.receiveOwn(rows(2, {}));
    found.store.receiveOwn(rows(2, loading));
    found.store.receiveOwn(rows(5, {}));
    assert.equal(found.count(), 5);
    assert.deepEqual(found.sentOwn, [page, page, { command: "agents/open-session", ...open }]);

    const stale = begin();
    stale.store.receiveOwn(rows(2, { status: { tone: "error", text: "That listing is no longer available." } }));
    assert.equal(stale.count(), 2);
    assert.deepEqual(stale.sentOwn, [page, { command: "agents/open-session", ...open }]);
  });

  it("keeps the last rows, and asks for nothing, until the connection has the project", () => {
    const row: AgentsRowView = { id: "agent:x", type: "agent", level: 1, label: "x", agentName: "x", expanded: true };
    const session: AgentsRowView = { id: "session:1", type: "session", level: 2, label: "s1", agentName: "x" };
    const t = setup();
    t.memory.places.set("open", { unfolded: true, snapshot: { rev: 1, focusedRowId: null, rows: [row, session] } });
    const next = setup(undefined, t.memory);
    const ids = (): string[] => next.store.own().snapshot!.rows.map(entry => entry.id);
    next.store.receiveOwn({ rev: 1, focusedRowId: null, rows: [{ ...row, id: "agent:other", agentName: "other", expanded: false }] });
    next.store.ownReady();
    assert.deepEqual(ids(), ["agent:x", "session:1"]);
    assert.deepEqual(next.sentOwn, []);
    next.ready.now = true;
    next.store.ownReady();
    next.store.receiveOwn({ rev: 2, focusedRowId: null, rows: [{ ...row, expanded: false }] });
    assert.deepEqual(next.sentOwn, [{ command: "agents/toggle-expand", agentName: "x" }], "an agent of the project alone is not forgotten");
    assert.deepEqual(ids(), ["agent:x", "session:1"]);
  });
});
