// 48-12 (TAB-02/TAB-03): the debounced browser viewport reporter. Pure module
// tests use an injected scheduler; the mount cases prove the capability gate
// (the native VSIX mount never reports scroll idle) and the flush seam.

import assert from "node:assert/strict";
import { disposeChatMounts, mountChatViewHarness } from "./support/chatMountHarness.js";
import { createAnchorReporter } from "../src/webview/anchorReporter.js";

type Report = { chatId: string; anchorItemId?: string; pinned: boolean };
type ReadValue = { anchorItemId?: string; pinned: boolean } | undefined;
type ReporterEnv = Parameters<typeof createAnchorReporter>[0];

function manualScheduler() {
  let time = 0;
  let next = 1;
  const tasks = new Map<number, { at: number; fn: () => void }>();
  const delays: number[] = [];
  return {
    schedule(fn: () => void, ms: number): unknown {
      delays.push(ms);
      const id = next++;
      tasks.set(id, { at: time + ms, fn });
      return id;
    },
    cancel(handle: unknown): void { tasks.delete(handle as number); },
    advance(ms: number): void {
      time += ms;
      for (const [id, task] of [...tasks]) {
        if (task.at > time) continue;
        tasks.delete(id);
        task.fn();
      }
    },
    pending: (): number => tasks.size,
    delays: (): number[] => [...delays],
  };
}

function harness(initial: ReadValue) {
  let value = initial;
  let chat = "c1";
  const posts: Report[] = [];
  const scheduler = manualScheduler();
  return {
    setValue(next: ReadValue) { value = next; },
    setChat(next: string) { chat = next; },
    posts,
    scheduler,
    env: {
      read: () => value,
      post: (report: Report) => { posts.push(report); },
      chatId: () => chat,
      schedule: scheduler.schedule,
      cancel: scheduler.cancel,
    } satisfies ReporterEnv,
  };
}

describe("anchor reporter (48-12, TAB-02)", () => {
  it("trailing-debounces three scroll notifications into one report after 200 ms", () => {
    const h = harness({ anchorItemId: "r0", pinned: false });
    const reporter = createAnchorReporter(h.env);

    reporter.notifyScroll();
    reporter.notifyScroll();
    reporter.notifyScroll();
    assert.equal(h.scheduler.delays().at(-1), 200, "default idle is 200 ms");
    h.scheduler.advance(199);
    assert.deepEqual(h.posts, [], "nothing before the idle");
    h.scheduler.advance(1);
    assert.deepEqual(h.posts, [{ chatId: "c1", anchorItemId: "r0", pinned: false }]);
  });

  it("never posts an unchanged value twice", () => {
    const h = harness({ anchorItemId: "r0", pinned: false });
    const reporter = createAnchorReporter(h.env);

    reporter.notifyScroll();
    h.scheduler.advance(200);
    assert.equal(h.posts.length, 1);
    reporter.notifyScroll();
    h.scheduler.advance(200);
    assert.equal(h.posts.length, 1, "an unchanged viewport is not re-reported");
  });

  it("keeps the scroll sample when the surface hides before the idle fires", () => {
    const h = harness({ anchorItemId: "r2", pinned: false });
    const reporter = createAnchorReporter(h.env);

    reporter.notifyScroll();
    h.setValue(undefined); // the launcher hid the chat surface
    h.scheduler.advance(200);
    assert.deepEqual(h.posts, [{ chatId: "c1", anchorItemId: "r2", pinned: false }]);
  });

  it("never overwrites a saved anchor with an unmeasurable switch-away", () => {
    const h = harness({ anchorItemId: "r2", pinned: false });
    const reporter = createAnchorReporter(h.env);

    reporter.notifyScroll();
    h.scheduler.advance(200);
    h.setValue(undefined); // hidden surface: no geometry to read
    reporter.reportNow("c1");
    assert.deepEqual(h.posts, [{ chatId: "c1", anchorItemId: "r2", pinned: false }]);
  });

  it("flush posts the pending value at once and cancels the timer", () => {
    const h = harness({ anchorItemId: "r0", pinned: false });
    const reporter = createAnchorReporter(h.env);

    reporter.notifyScroll();
    h.setValue({ anchorItemId: "r4", pinned: false });
    reporter.flush();
    assert.deepEqual(h.posts, [{ chatId: "c1", anchorItemId: "r4", pinned: false }]);
    assert.equal(h.scheduler.pending(), 0, "the pending timer was cancelled");
    h.scheduler.advance(500);
    assert.equal(h.posts.length, 1, "no duplicate after the cancelled idle");
  });

  it("dispose cancels without posting", () => {
    const h = harness({ anchorItemId: "r0", pinned: false });
    const reporter = createAnchorReporter(h.env);

    reporter.notifyScroll();
    reporter.dispose();
    h.scheduler.advance(500);
    assert.deepEqual(h.posts, []);
    reporter.notifyScroll();
    h.scheduler.advance(500);
    assert.deepEqual(h.posts, [], "a disposed reporter never reports");
  });

  it("names the outgoing chat on reportNow and dedupes per chat", () => {
    const h = harness({ anchorItemId: "r1", pinned: false });
    const reporter = createAnchorReporter(h.env);

    reporter.reportNow("c1");
    assert.deepEqual(h.posts, [{ chatId: "c1", anchorItemId: "r1", pinned: false }]);
    reporter.reportNow("c1");
    assert.equal(h.posts.length, 1, "the same chat's unchanged value is a no-op");
    reporter.reportNow("");
    assert.equal(h.posts.length, 1, "an empty outgoing id reports nothing");
    h.setValue({ anchorItemId: "r7", pinned: true });
    reporter.reportNow("c2");
    assert.deepEqual(h.posts.at(-1), { chatId: "c2", anchorItemId: "r7", pinned: true });
    reporter.reportNow("c1");
    assert.deepEqual(h.posts.at(-1), { chatId: "c1", anchorItemId: "r7", pinned: true });
    assert.equal(h.posts.length, 3, "c2's report did not consume c1's dedupe slot");
    h.setValue({ anchorItemId: "r1", pinned: false });
    reporter.reportNow("c1");
    assert.deepEqual(h.posts.at(-1), { chatId: "c1", anchorItemId: "r1", pinned: false });
  });
});

// --- capability gate on the real compiled mount -------------------------------

const tableView = (chatId: string): Record<string, unknown> => ({ t: "view", view: "show-chat", chatId, cwd: "/w" });
const ITEMS = Array.from({ length: 6 }, (_, i) => ({ type: "notice", id: `r${i}`, text: `row ${i}` }));

function mount(options: { viewportReports: boolean }) {
  const harness = mountChatViewHarness({
    manualTimers: true,
    capabilities: { viewportReports: options.viewportReports },
  });
  return {
    root: harness.root,
    frames: harness.sent,
    receive: harness.receive,
    handle: harness.view,
    cleanup: harness.dispose,
  };
}

afterEach(disposeChatMounts);

const anchors = (frames: Record<string, unknown>[]): Record<string, unknown>[] =>
  frames.filter(frame => frame.command === "chat/anchor");

describe("chat mount viewport capability (48-12, G-VSIX)", () => {
  it("a mount without viewportReports attaches no scroll reporter and flush is a no-op", () => {
    const mountHarness = mount({ viewportReports: false });
    try {
      mountHarness.receive(tableView("c1"));
      mountHarness.receive({ t: "snapshot", chatId: "c1", rev: 1, items: ITEMS });
      const timeline = mountHarness.root.querySelector("[data-role='timeline']")!;
      timeline.clientHeight = 50;
      timeline.scrollTop = 40;
      timeline.dispatch("scroll");
      mountHarness.handle.flushAnchor?.();
      assert.deepEqual(anchors(mountHarness.frames), [], "the native mount never gain scroll-idle reports");
      // The switch-away report is unchanged even without the capability.
      mountHarness.receive(tableView("c2"));
      assert.equal(anchors(mountHarness.frames).length, 1, "switch-away still reports");
      assert.equal(anchors(mountHarness.frames)[0].chatId, "c1");
    } finally { mountHarness.cleanup(); }
  });

  it("a viewportReports mount reports the current viewport on flushAnchor", () => {
    const mountHarness = mount({ viewportReports: true });
    try {
      mountHarness.receive(tableView("c1"));
      mountHarness.receive({ t: "snapshot", chatId: "c1", rev: 1, items: ITEMS });
      const timeline = mountHarness.root.querySelector("[data-role='timeline']")!;
      timeline.clientHeight = 30; // 120 - 40 - 30 = 50 px from the bottom → unpinned
      timeline.scrollTop = 40; // rows are 20 px; r2 sits at the viewport top
      timeline.dispatch("scroll");
      mountHarness.handle.flushAnchor?.();
      const sent = anchors(mountHarness.frames);
      assert.equal(sent.length, 1);
      assert.deepEqual({ ...sent[0] }, { command: "chat/anchor", chatId: "c1", anchorItemId: "r2", pinned: false });
    } finally { mountHarness.cleanup(); }
  });
});
