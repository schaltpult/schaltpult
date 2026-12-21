// Extracted from ./viewportState.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 37-01 (UXR-03): the viewport-state seam. Two groups:
//  - a direct mount of the real compiled timelineView counts emissions at the
//    seam (the pill dedupes, so the browser-driven group can only observe
//    consequences);
//  - the compiled bundle group pins the geometry matrix through the public UI.
// No private Element stub: the shared harness is the only DOM.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext, renderer } from "./support/fakeDom.js";

interface ViewportState {
  detached: boolean;
  grewBelow: boolean;
}

interface Mounted {
  append(item: unknown): void;
  patch(id: string, item: unknown): void;
  remove(id: string): void;
  apply(mutate: () => void): void;
  replaceSnapshot(items: unknown[], target: Record<string, unknown>): void;
  refreshViewport(): void;
  focusNewest(): boolean;
  dispose(): void;
}

const tick = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

const notices = (n: number): { type: string; id: string; text: string }[] =>
  Array.from({ length: n }, (_, i) => ({ type: "notice", id: `r${i}`, text: `row ${i}` }));

const cueOf = (pill: Element): Element => {
  const cue = pill.find((el) => el.className === "jump-to-latest-cue");
  assert.ok(cue, "the cue span must exist inside the button");
  return cue!;
};

/** Direct mount of the compiled component with a seam spy. */
const directMount = (clientHeight: number): {
  tl: Element;
  view: Mounted;
  emissions: ViewportState[];
  /** CR-01: simulate a box-size change (composer drag, pane resize). */
  resize: () => void;
} => {
  const env = minimalContext();
  const prefsModule = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "viewPreferences.js"));
  const ViewPreferences = prefsModule.ViewPreferences as new () => unknown;
  const prefs = new ViewPreferences();
  const module = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "timelineView.js"));
  const create = module.createTimelineView as (
    el: Element,
    env: Record<string, unknown>,
  ) => Mounted;
  const tl = new Element("div");
  tl.isRoot = true;
  tl.clientHeight = clientHeight;
  const emissions: ViewportState[] = [];
  const view = create(tl, {
    chatId: () => "c",
    scope: () => "root",
    prefs,
    emit: () => undefined,
    onCrashSeen: () => undefined,
    onViewport: (state: ViewportState) => emissions.push(state),
  });
  return { tl, view, emissions, resize: env.resize };
};

describe("viewport state (UXR-03)", () => {
  describe("emission counts at the seam", () => {

    it("(ii) three mutations in one flush still emit exactly once", async () => {
      const { view, emissions } = directMount(100);
      view.replaceSnapshot(notices(25), {});
      emissions.length = 0;
      view.apply(() => view.append({ type: "notice", id: "a", text: "x" }));
      view.apply(() => view.append({ type: "notice", id: "b", text: "x" }));
      view.apply(() => view.patch("r1", { type: "notice", id: "r1", text: "grown" }));
      await tick();
      assert.equal(emissions.length, 1, "one op batch → one emission");
    });
  });

  describe("geometry through the compiled bundle", () => {
    const boot = (rows: number, clientHeight: number): { dom: ReturnType<typeof renderer>; tl: Element } => {
      const dom = renderer(false);
      dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w" });
      const tl = dom.root.querySelector("[data-role='timeline']")!;
      tl.clientHeight = clientHeight;
      dom.receive({ t: "snapshot", chatId: "c", rev: 1, items: notices(rows) });
      return { dom, tl };
    };
    const pillOf = (dom: ReturnType<typeof renderer>): Element => dom.root.querySelector(".jump-to-latest")!;

    it("(a) an end append below a detached viewport leaves scrollTop unchanged", async () => {
      const { dom, tl } = boot(20, 100);
      tl.scrollTop = 0;
      tl.dispatch("scroll");
      dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "notice", id: "new", text: "x" } } });
      await tick();
      assert.equal(tl.scrollTop, 0);
      assert.ok(!pillOf(dom).hasAttribute("hidden"), "the detached reader keeps the control");
    });

    it("(b) a patch growing a row below the viewport leaves scrollTop unchanged", async () => {
      const { dom, tl } = boot(10, 60);
      tl.scrollTop = 0;
      dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "patch", id: "r9", patch: { type: "notice", id: "r9", text: "grown" } } });
      dom.rows()[9].offsetHeight = 120;
      await tick();
      assert.equal(tl.scrollTop, 0);
      assert.ok(!cueOf(pillOf(dom)).hasAttribute("hidden"), "growth below sets the cue");
    });

    it("(c) a patch growing a row above the viewport compensates by the delta", async () => {
      const { dom, tl } = boot(10, 60);
      tl.scrollTop = 40;
      dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "patch", id: "r0", patch: { type: "notice", id: "r0", text: "grown" } } });
      dom.rows()[0].offsetHeight = 120;
      await tick();
      assert.equal(tl.scrollTop, 140);
      assert.ok(cueOf(pillOf(dom)).hasAttribute("hidden"), "growth above the viewport never sets the cue");
    });

    it("(d) a pinned append follows the new bottom", async () => {
      const { dom, tl } = boot(5, 50);
      tl.scrollTop = 50;
      dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "notice", id: "new", text: "x" } } });
      await tick();
      assert.equal(tl.scrollTop, 120);
    });
  });
});
