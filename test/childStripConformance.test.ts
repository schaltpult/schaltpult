// 56-18 (SUB-01/SUB-04, UI-SPEC §5/§14.1): the current breadcrumb crumb is
// exposed to assistive tech in the browser only. `currentCrumb` is an additive
// optional fact the browser host supplies and the native builder omits, so the
// VSIX breadcrumb gains no attribute (D-02).
import assert from "node:assert/strict";
import { renderer } from "./support/fakeDom.js";

const CHAT = "root-1";
const CHILD = "c1";

type Crumb = { label: string; chatId: string; childId?: string };

type Facts = {
  designation: string;
  breadcrumb: Crumb[];
  pinnedNotice: string;
  cancelPermitted: boolean;
  cancelPending: boolean;
  historical: boolean;
  usage: { used?: number; cost?: { amount: number; currency: string } } | null;
  usageHistorical: boolean;
  dirs: Record<string, never>;
  currentCrumb?: true;
};

function facts(patch: Partial<Facts> = {}): Facts {
  return {
    designation: "Subagent · Reader",
    breadcrumb: [
      { label: "Root", chatId: CHAT },
      { label: "Researcher", chatId: CHAT, childId: "c0" },
      { label: "Reader", chatId: CHAT, childId: CHILD },
    ],
    pinnedNotice: "This subagent's work is assigned by Researcher.",
    cancelPermitted: false,
    cancelPending: false,
    historical: false,
    usage: null,
    usageHistorical: false,
    dirs: {},
    ...patch,
  };
}

type View = { t: "view"; view: "show-child"; chatId: string; childId: string; cwd: string; draft: null } & Facts;

function view(patch: Partial<Facts> = {}): View {
  return { t: "view", view: "show-child", chatId: CHAT, childId: CHILD, cwd: "/ws", draft: null, ...facts(patch) };
}

function patchView(patch: Partial<Facts> = {}) {
  return { t: "child-facts", chatId: CHAT, childId: CHILD, ...facts(patch) };
}

type Harness = ReturnType<typeof renderer>;

const breadcrumb = (r: Harness) => r.root.querySelector(`[data-role='child-breadcrumb']`)!;
const crumbButtons = (r: Harness) => breadcrumb(r).children.filter((c) => c.tag === "button");
const separators = (r: Harness) => breadcrumb(r).children.filter((c) => !(c.tag === "button"));

describe("child strip breadcrumb current crumb (browser-supplied fact, 56-18)", () => {
  it("marks only the last crumb with aria-current when the browser fact is present", () => {
    const r = renderer(false);
    r.receive(view({ currentCrumb: true }));
    const crumbs = crumbButtons(r);
    assert.equal(crumbs.length, 3, "one button per crumb");
    assert.equal(crumbs[0]!.getAttribute("aria-current"), null, "an earlier crumb carries no attribute");
    assert.equal(crumbs[1]!.getAttribute("aria-current"), null);
    assert.equal(crumbs[2]!.getAttribute("aria-current"), "true", "the last crumb is the current location");
    assert.equal(crumbs[2]!.textContent, "Reader");
    for (const sep of separators(r)) assert.equal(sep.getAttribute("aria-current"), null, "a separator never carries it");
  });

  it("a reported child usage record that holds no values shows the unavailable text, historical or not", () => {
    const line = (r: Harness) => r.root.querySelector(`[data-role='child-usage']`)!;
    for (const usageHistorical of [false, true]) {
      const r = renderer(false);
      r.receive(view());
      r.receive(patchView({ usage: {}, usageHistorical }));
      assert.equal(line(r).textContent, "Context unavailable", "a report holding nothing shows the placeholder");
      assert.ok(!line(r).title.includes("historical"), "no suffix without usage numbers");
      assert.ok(!line(r).title.includes("has not reported"), "the subagent did report");
      r.receive(patchView({ usage: { used: 7, cost: { amount: 0.2, currency: "USD" } }, usageHistorical }));
      assert.equal(line(r).textContent, "7 tokens · $0.2");
      assert.equal(line(r).title, `7 tokens used · $0.2${usageHistorical ? " (historical)" : ""}`);
    }
  });

  it("renders no aria-current on any crumb when the fact is absent (native byte-identity)", () => {
    const r = renderer(false);
    r.receive(view());
    assert.ok(crumbButtons(r).length === 3);
    for (const crumb of crumbButtons(r)) assert.equal(crumb.getAttribute("aria-current"), null);
    for (const sep of separators(r)) assert.equal(sep.getAttribute("aria-current"), null);
  });

  it("a label change rebuilds the crumbs and marks only the new last crumb", () => {
    const r = renderer(false);
    r.receive(view({ currentCrumb: true }));
    const before = crumbButtons(r);
    r.receive(patchView({
      currentCrumb: true,
      breadcrumb: [
        { label: "Root", chatId: CHAT },
        { label: "Reader", chatId: CHAT, childId: CHILD },
      ],
    }));
    const after = crumbButtons(r);
    assert.equal(after.length, 2, "the rebuilt tree follows the new labels");
    assert.notStrictEqual(after[1], before[1], "label change rebuilds nodes");
    assert.equal(after[0]!.getAttribute("aria-current"), null);
    assert.equal(after[1]!.getAttribute("aria-current"), "true", "only the new last crumb is current");
    assert.equal(after[1]!.textContent, "Reader");
  });

  it("a live child-facts patch keeps the attribute on the last crumb and never on a separator", () => {
    const r = renderer(false);
    r.receive(view({ currentCrumb: true }));
    const last = crumbButtons(r).at(-1)!;
    r.receive(patchView({ currentCrumb: true, pinnedNotice: "updated notice" }));
    assert.equal(crumbButtons(r).at(-1), last, "unchanged labels keep their nodes");
    assert.equal(last.getAttribute("aria-current"), "true", "the attribute survives the patch");
    for (const sep of separators(r)) assert.equal(sep.getAttribute("aria-current"), null);
  });

  it("a patch that drops the fact removes the attribute (never a stale current crumb)", () => {
    const r = renderer(false);
    r.receive(view({ currentCrumb: true }));
    r.receive(patchView({ breadcrumb: facts().breadcrumb }));
    for (const crumb of crumbButtons(r)) assert.equal(crumb.getAttribute("aria-current"), null);
  });
});
