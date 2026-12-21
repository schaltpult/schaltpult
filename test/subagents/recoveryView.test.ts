// 23-05 (RCVY-06): Wave-0 recoveryView suite — the historical child transcript
// view's user-visible recovery surfaces through the shared fakeDom harness
// booting the COMPILED webview bundle (never a private Element stub — repo
// AGENTS error mode). Cases are red until the show-child payload fields
// (historicalBanner/gap lines/unavailable/staging) + renderer branches ship:
//   1. host-built banner renders exactly the host string, absent = no banner
//   2. unavailable payload renders the empty state instead of the timeline,
//      breadcrumb nav present, no composer, no root-redirect op
//   3. historical payload keeps the muted strip class + read-only surface
//   4. agent-provided gap lines render verbatim from the host string list
//   5. no silent root redirect — an unavailable/unrestorable view never emits
//      a root-targeting op (assert on the posted-intent log)

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "../support/fakeDom.js";

type R = ReturnType<typeof renderer>;

type ChildView = {
  t: "view";
  view: "show-child";
  chatId: string;
  childId: string;
  cwd: string;
  designation: string;
  breadcrumb: { label: string; chatId: string; childId?: string }[];
  pinnedNotice: string;
  cancelPermitted: boolean;
  cancelPending: boolean;
  historical: boolean;
  usage: unknown;
  usageHistorical: boolean;
  dirs: { cwd?: string; additionalDirectories?: string[] };
  draft: null;
  historicalBanner?: string;
  gapLines?: string[];
  unavailable?: true;
  staging?: true;
};

const base = (extra: Partial<ChildView> = {}): ChildView => ({
  t: "view",
  view: "show-child",
  chatId: "root-1",
  childId: "c1",
  cwd: "/ws",
  designation: "Subagent · Researcher",
  breadcrumb: [{ label: "Root talk", chatId: "root-1" }],
  pinnedNotice: "This subagent's work is assigned by Root talk.",
  cancelPermitted: false,
  cancelPending: false,
  historical: false,
  usage: null,
  usageHistorical: false,
  dirs: {},
  draft: null,
  ...extra,
});

/** The shared harness boots with a show-chat prime; child tests re-receive
 * the show-child view message directly (childShell re-shells #app). */
const childRenderer = (): R => renderer(false);

const plain = (m: Record<string, unknown>): Record<string, unknown> =>
  JSON.parse(JSON.stringify(m)) as Record<string, unknown>;

/** Every posted intent (the op log) minus the boot-time ready signal —
 * used for the no-redirect assertion. */
const allIntents = (r: R): Record<string, unknown>[] =>
  r.sent.filter((m) => m.command !== "webview/ready").map(plain);

describe("recoveryView (23-05, RCVY-06) — banner, unavailable, no-redirect", () => {
  it("banner: a historical payload with the banner field renders the exact host string; absent = no banner; no per-item chip element", () => {
    const r = childRenderer();
    r.receive(base({
      historical: true,
      historicalBanner: "Agent-reported history — may be incomplete",
    }));
    const banner = r.root.querySelector("[data-role=\"child-historical-banner\"]");
    assert.ok(banner, "banner element exists in the historical strip block");
    assert.equal(
      banner!.textContent,
      "Agent-reported history — may be incomplete",
      "the banner renders the host string verbatim (textContent only)",
    );
    // No per-item historical chips anywhere (RCVY-06: view-level banner only).
    assert.equal(
      r.root.querySelectorAll(".chip-historical").length,
      0,
      "no per-item historical chip element exists",
    );
    // Absent field = no banner element at all.
    r.receive(base());
    assert.equal(
      r.root.querySelector("[data-role=\"child-historical-banner\"]"),
      undefined,
      "absent banner field renders no banner",
    );
  });

  it("unavailable: an unavailable payload renders the empty state instead of the timeline, keeps the breadcrumb nav, has no composer", () => {
    const r = childRenderer();
    r.receive(base({ unavailable: true }));
    assert.equal(r.root.querySelector("[data-role=\"timeline\"]"), undefined, "no timeline region in the unavailable branch");
    const empty = r.root.querySelector("[data-role=child-unavailable]");
    assert.ok(empty, "the dedicated unavailable empty-state element renders");
    assert.ok((empty!.textContent ?? "").length > 0, "the host-built empty-state text is present");
    const crumb = r.root.querySelector("[data-role=\"child-breadcrumb\"]");
    assert.ok(crumb, "breadcrumb ancestor navigation survives the unavailable branch");
    assert.ok(crumb!.children.some((c) => c.tag === "button"), "the breadcrumb link is a button");
    // The child view has no composer by construction; the unavailable branch
    // keeps it that way — no ghost chrome at all.
    for (const id of ["composer-input", "composer-btn", "composer-attach"]) {
      assert.equal(r.document.getElementById(id), undefined, `${id} must not exist`);
    }
  });

  it("historical: the historical payload keeps the muted strip class and the read-only surface (no live-only action controls)", () => {
    const r = childRenderer();
    r.receive(base({
      historical: true,
      historicalBanner: "Agent-reported history — may be incomplete",
      cancelPermitted: false,
    }));
    const strip = r.root.find((e) => e.classList.contains("child-strip"));
    assert.ok(strip, "the child strip renders");
    assert.ok(strip!.classList.contains("historical"), "the existing muted historical strip class is kept");
    // Read-only surface: no cancel control for a historical child (the host
    // computed cancelPermitted:false) and no live-only action elements.
    assert.equal(r.root.querySelector("[data-role=\"child-cancel\"]"), undefined, "no cancel control on a historical child");
    assert.ok(r.root.querySelector("[data-role=\"timeline\"]"), "the read-only transcript timeline still renders");
    // The composer stays physically omitted.
    assert.equal(r.root.querySelector("[data-role=\"composer-input\"]"), undefined, "no composer in the child view");
  });

  it("gap lines: agent-provided gap lines render verbatim from the host string list", () => {
    const r = childRenderer();
    r.receive(base({
      historical: true,
      historicalBanner: "Agent-reported history — may be incomplete",
      gapLines: ["Messages 1–4 are missing from the agent-reported history", "Tool output for Search was not retained"],
    }));
    const lines = r.root.querySelectorAll(".child-historical-gap");
    assert.equal(lines.length, 2, "exactly one element per host-provided gap line");
    assert.deepEqual(
      lines.map((l: FakeElement) => l.textContent),
      ["Messages 1–4 are missing from the agent-reported history", "Tool output for Search was not retained"],
      "gap lines render the host strings verbatim, in order",
    );
    // No gap elements without the field.
    r.receive(base());
    assert.equal(r.root.querySelectorAll(".child-historical-gap").length, 0, "no gap lines without the host list");
  });

  it("no silent root redirect: handling an unavailable/unrestorable view never emits a root-targeting op", () => {
    const r = childRenderer();
    r.receive(base({ unavailable: true }));
    // Receiving and interacting with the unavailable view posts only the
    // breadcrumb's local select intent when a crumb is clicked — never a
    // show-root / activateRoot / close-and-return op (spec: never silently
    // redirect user actions to the root).
    const crumb = r.root.querySelector("[data-role=\"child-breadcrumb\"]")!
      .children.find((c) => c.tag === "button")! as FakeElement;
    crumb.click();
    const intents = allIntents(r);
    assert.deepEqual(
      intents.filter((m) => typeof m.command === "string" && /root|close|activate|welcome/.test(m.command as string)),
      [],
      "no root-redirect op was emitted",
    );
    assert.deepEqual(
      intents.filter((m) => m.command === "child/select"),
      [{ command: "child/select", chatId: "root-1" }],
      "the only intent is the local breadcrumb select",
    );
    // The same holds for the historical read-only view.
    const r2 = childRenderer();
    r2.receive(base({ historical: true, historicalBanner: "Agent-reported history — may be incomplete" }));
    assert.deepEqual(
      allIntents(r2),
      [],
      "receiving an unrestorable historical view emits no op at all",
    );
  });
});
