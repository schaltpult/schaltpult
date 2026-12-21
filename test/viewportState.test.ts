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
    it("(i) one burst flush emits exactly once", async () => {
      const { view, emissions } = directMount(100);
      view.replaceSnapshot(notices(25), {});
      emissions.length = 0;
      view.apply(() => view.append({ type: "notice", id: "new", text: "x" }));
      await tick();
      assert.equal(emissions.length, 1, "append is reported by the flush only");
    });

    it("(iii) append, patch and remove alone emit nothing", async () => {
      const { view, emissions } = directMount(100);
      view.replaceSnapshot(notices(25), {});
      emissions.length = 0;
      view.append({ type: "notice", id: "a", text: "x" });
      view.patch("r1", { type: "notice", id: "r1", text: "grown" });
      view.remove("r2");
      assert.equal(emissions.length, 0, "no emission in the synchronous window");
      await tick();
      assert.equal(emissions.length, 0, "and none from a mutation-free tick");
    });

    it("(iv) each scroll dispatch emits once; a quiet tick emits none", async () => {
      const { tl, view, emissions } = directMount(100);
      view.replaceSnapshot(notices(25), {});
      emissions.length = 0;
      tl.scrollTop = 0;
      tl.dispatch("scroll");
      assert.equal(emissions.length, 1);
      tl.scrollTop = 100;
      tl.dispatch("scroll");
      assert.equal(emissions.length, 2);
      await tick();
      assert.equal(emissions.length, 2, "no emission without a trigger");
    });

    it("(v) a box-size change re-derives and emits once without a scroll event", () => {
      const { tl, view, emissions, resize } = directMount(100);
      view.replaceSnapshot(notices(25), {});
      tl.scrollTop = 400; // pinned at the bottom of 500px content
      tl.dispatch("scroll");
      emissions.length = 0;
      tl.clientHeight = 40; // composer grew: the transcript lost 60px
      resize();
      assert.equal(emissions.length, 1, "the observer is the only trigger");
      assert.equal(emissions[0]!.detached, true);
      assert.equal(emissions[0]!.grewBelow, false, "a resize is not content growth");
    });

    it("(vi) dispose disconnects the box observer", () => {
      const { tl, view, emissions, resize } = directMount(100);
      view.replaceSnapshot(notices(25), {});
      view.dispose();
      emissions.length = 0;
      tl.clientHeight = 10;
      resize();
      assert.equal(emissions.length, 0, "no emission after disposal");
    });

    it("returns false from focusNewest on an empty timeline", () => {
      const { view } = directMount(100);
      view.replaceSnapshot([], {});
      assert.equal(view.focusNewest(), false);
    });

    it("never releases a pre-existing timeline tabindex (child cancel hand-off)", () => {
      const { tl, view } = directMount(100);
      tl.setAttribute("tabindex", "-1");
      // No id-bearing row: focusNewest falls back to the timeline itself.
      view.replaceSnapshot([{ type: "notice", id: "", text: "x" }], {});
      assert.equal(view.focusNewest(), true);
      assert.equal(tl.getAttribute("tabindex"), "-1");
      // Re-target a real row: the timeline's own attribute is not ours to strip.
      view.replaceSnapshot(notices(2), {});
      assert.equal(view.focusNewest(), true);
      assert.equal(tl.getAttribute("tabindex"), "-1", "a pre-existing tabindex survives");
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

    it("(e) a removal-only burst leaves scrollTop unchanged", async () => {
      const { dom, tl } = boot(10, 60);
      tl.scrollTop = 40;
      dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "remove", id: "r9" } });
      await tick();
      assert.equal(tl.scrollTop, 40);
    });

    it("(f) a zero-layout burst never assigns scrollTop", async () => {
      const { dom, tl } = boot(25, 0);
      assert.equal(tl.scrollTop, 500, "the restore pinned to the content end");
      dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "notice", id: "new", text: "x" } } });
      await tick();
      assert.equal(tl.scrollTop, 500, "display:none shape: no follow, no snap");
    });

    it("(g) the pill changes only after the microtask flush", async () => {
      const { dom, tl } = boot(25, 100);
      tl.scrollTop = 0; // move without a scroll event: the rendered state is stale
      const pill = pillOf(dom);
      assert.ok(pill.hasAttribute("hidden"));
      dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "notice", id: "new", text: "x" } } });
      assert.ok(pill.hasAttribute("hidden"), "no synchronous emission from the mutation");
      await tick();
      assert.ok(!pill.hasAttribute("hidden"), "the flush re-derives detachment");
    });

    it("(h) a scroll dispatch re-derives detachment from live geometry", async () => {
      const { dom, tl } = boot(25, 100);
      tl.scrollTop = 0;
      tl.dispatch("scroll");
      assert.ok(!pillOf(dom).hasAttribute("hidden"), "visible inside the flush window");
      dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { type: "notice", id: "new", text: "x" } } });
      await tick();
      assert.equal(tl.scrollTop, 0);
    });
  });
});
