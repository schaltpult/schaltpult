// Extracted from ./childStripCancel.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 56-16 (SUB-08, UI-SPEC §10/§13.1): the browser strip's one destructive
// control carries the host-supplied inline confirmation. The fact is additive
// and optional — a native payload (no fact) keeps its shipped single-activation
// control; the browser payload reveals, sends exactly once, dismisses safely,
// and defers to the pending fact.
import assert from "node:assert/strict";
import { renderer } from "./support/fakeDom.js";

const CHAT = "root-1";
const CHILD = "c1";

const CONFIRM = {
  prompt: "Stop this subagent's current work?",
  confirm: "Cancel work",
  keep: "Keep waiting",
};

type Facts = {
  designation: string;
  breadcrumb: { label: string; chatId: string; childId?: string }[];
  pinnedNotice: string;
  cancelPermitted: boolean;
  cancelPending: boolean;
  historical: boolean;
  usage: null;
  usageHistorical: boolean;
  dirs: Record<string, never>;
  cancelConfirmation?: typeof CONFIRM;
};

function facts(patch: Partial<Facts> = {}): Facts {
  return {
    designation: "Subagent · Researcher",
    breadcrumb: [{ label: "Root", chatId: CHAT }],
    pinnedNotice: "This subagent's work is assigned by Root.",
    cancelPermitted: true,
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

type Harness = ReturnType<typeof renderer>;

const byRole = (r: Harness, role: string) => r.root.querySelector(`[data-role='${role}']`);
const byClass = (r: Harness, cls: string) => r.root.querySelector(`.${cls}`);

describe("child strip cancel confirmation (browser-supplied fact)", () => {

  it("a payload with neither a grant nor a confirmation renders no cancel control", () => {
    const r = renderer(false);
    r.receive(view({ cancelPermitted: false, cancelPending: false }));
    assert.equal(byRole(r, "child-cancel"), undefined);
    assert.equal(byClass(r, "child-cancel-confirm"), undefined);
  });
});
