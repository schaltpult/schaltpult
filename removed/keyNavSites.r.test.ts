// Extracted from ./keyNavSites.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Characterisation of the per-site keyboard wiring ported to stepIndex: the
// expected results below are the OLD inline formulas (transcribed from HEAD),
// computed independently of stepIndex, and asserted through the real
// components on the shared fake DOM.

import assert from "node:assert/strict";
import { join } from "node:path";
import type { AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import type { CardSummary, OverviewSnapshot } from "../src/agentOverview/contract.js";
import {
  agentsRenderer,
  Element,
  loadWebviewModule,
  minimalContext,
  overviewRenderer,
  type MinimalContext,
} from "./support/fakeDom.js";

const NAV_KEYS = ["ArrowDown", "ArrowUp", "Home", "End"] as const;
const OTHER_KEYS = ["a", "PageDown"]; // characters, not activation keys
const ALL_KEYS = [...NAV_KEYS, ...OTHER_KEYS];

interface SiteResult {
  handled: boolean;
  target: number | undefined;
}

// actionMenu.ts HEAD keydown: wrap; at = focused item or -1.
function oldActionMenu(key: string, at: number, n: number): SiteResult {
  if (n === 0) return { handled: false, target: undefined };
  let next = -1;
  if (key === "ArrowDown") next = (at + 1) % n;
  else if (key === "ArrowUp") next = at <= 0 ? n - 1 : at - 1;
  else if (key === "Home") next = 0;
  else if (key === "End") next = n - 1;
  return next >= 0 ? { handled: true, target: next } : { handled: false, target: undefined };
}

// overviewComponent.walkKeys HEAD: clamp; no refocus of the current element.
function oldWalkKeys(key: string, cur: number, n: number): SiteResult {
  if (!(NAV_KEYS as readonly string[]).includes(key)) return { handled: false, target: undefined };
  const next = key === "Home" ? 0
    : key === "End" ? n - 1
    : key === "ArrowDown" ? Math.min(cur + 1, n - 1)
    : Math.max(cur - 1, 0);
  return { handled: true, target: n > 0 && next !== cur ? next : undefined };
}

// agentsComponent.rowKeys HEAD: clamp; a move past either end does nothing.
function oldRowKeys(key: string, cur: number, n: number): SiteResult {
  if (key === "ArrowDown" || key === "ArrowUp") {
    const next = key === "ArrowDown" ? cur + 1 : cur - 1;
    return { handled: true, target: next >= 0 && next < n ? next : undefined };
  }
  if (key === "Home" || key === "End") {
    const target = n === 0 ? undefined : key === "Home" ? 0 : n - 1;
    return { handled: true, target };
  }
  return { handled: false, target: undefined };
}

type ActionMenu = { close(): void; element: Element };
type ActionMenuOptions = {
  opener: Element;
  host: Element;
  items: readonly { label: string; run(): void }[];
  className: string;
  itemClassName: string;
};
type ActionMenuModule = { createActionMenu(options: ActionMenuOptions): ActionMenu };

function make(ctx: MinimalContext, tag: string): Element {
  const el = new Element(tag);
  el.ownerDocument = ctx.document;
  return el;
}

describe("keyNav site characterisation — actionMenu", () => {
  it("matches the old wrap table for every item count, start position and key", () => {
    const ctx = minimalContext();
    const create = (loadWebviewModule(ctx.context, join(__dirname, "..", "src", "webview", "actionMenu.js")) as ActionMenuModule)
      .createActionMenu;
    for (let n = 1; n <= 4; n++) {
      for (let at = -1; at < n; at++) {
        for (const key of ALL_KEYS) {
          const host = make(ctx, "div");
          const opener = make(ctx, "button");
          ctx.root.append(host, opener);
          opener.setAttribute("aria-haspopup", "menu");
          const menu = create({
            opener,
            host,
            items: Array.from({ length: n }, (_, i) => ({ label: `Item ${i}`, run: () => undefined })),
            className: "menu-popup",
            itemClassName: "menu-item",
          });
          const buttons = menu.element.querySelectorAll("button");
          if (at < 0) ctx.document.activeElement = null;
          else buttons[at]!.focus();

          const old = oldActionMenu(key, at, n);
          const prevented = menu.element.dispatch("keydown", { key });
          const label = `n=${n} at=${at} key=${JSON.stringify(key)}`;
          assert.equal(prevented, old.handled, `dispatch handling — ${label}`);
          const focused = buttons.findIndex((button) => button === ctx.document.activeElement);
          assert.equal(focused, old.target ?? at, `focused item — ${label}`);
          menu.close();
        }
      }
    }
  });
});

function card(chatId: string): CardSummary {
  return {
    chatId,
    title: `Conversation ${chatId}`,
    agentDisplayName: "nobs",
    agentKey: "nobs",
    directoryLabel: "ws",
    directoryFull: "/home/buz/code/ws",
    primary: "working",
    unread: false,
    draft: false,
    permittedActions: ["rename", "cancel-turn", "stop-and-close"],
  };
}

function overviewSnapshot(ids: readonly string[]): OverviewSnapshot {
  return {
    overviewRev: 1,
    selection: { t: "none" },
    cards: ids.map(card),
    counts: { open: ids.length },
  };
}

function overviewMainButton(r: ReturnType<typeof overviewRenderer>, chatId: string): Element {
  const item = r.root.find((el) => el.dataset.chatId === chatId);
  assert.ok(item, `card ${chatId} mounted`);
  const button = item!.find((el) => el.classList.contains("card-main"));
  assert.ok(button, `card ${chatId} main button`);
  return button!;
}

describe("keyNav site characterisation — overview walkKeys", () => {
  it("matches the old clamp table without refocusing the current card", () => {
    for (let n = 1; n <= 4; n++) {
      const ids = Array.from({ length: n }, (_, i) => `c${i}`);
      const r = overviewRenderer();
      r.receive({ t: "overview", snapshot: overviewSnapshot(ids) });
      const buttons = ids.map((id) => overviewMainButton(r, id));
      for (let cur = 0; cur < n; cur++) {
        for (const key of ALL_KEYS) {
          buttons[cur]!.focus();
          const old = oldWalkKeys(key, cur, n);
          const prevented = buttons[cur]!.dispatch("keydown", { key });
          const label = `n=${n} cur=${cur} key=${JSON.stringify(key)}`;
          assert.equal(prevented, old.handled, `dispatch handling — ${label}`);
          const focused = buttons.findIndex((button) => button === r.document.activeElement);
          assert.equal(focused, old.target ?? cur, `focused card — ${label}`);
        }
      }
    }
  });
});

const agentRow: AgentsRowView = {
  id: "agent:claude", type: "agent", level: 1, label: "Claude",
  expanded: true, agentName: "claude",
};

function sessionRow(index: number): AgentsRowView {
  return {
    id: `session:claude:/ws:s${index}`, type: "session", level: 2,
    label: `Session ${index}`, source: "local",
    agentName: "claude", cwd: "/ws", sessionId: `s${index}`,
  };
}

function agentsSnapshot(rows: readonly AgentsRowView[]): AgentsSnapshot {
  return { rev: 1, rows, focusedRowId: null };
}

function rowById(root: Element, id: string): Element {
  const row = root.find((el) => el.dataset.rowId === id);
  assert.ok(row, `row ${id} rendered`);
  return row!;
}

describe("keyNav site characterisation — agents rowKeys", () => {
  it("matches the old clamp table and keeps a move past either end inert", () => {
    for (let n = 1; n <= 4; n++) {
      const rows = [agentRow, ...Array.from({ length: n - 1 }, (_, i) => sessionRow(i + 1))];
      const ids = rows.map((row) => row.id);
      const view = agentsRenderer();
      view.receive({ t: "agents", snapshot: agentsSnapshot(rows) });
      for (let cur = 0; cur < n; cur++) {
        for (const key of ALL_KEYS) {
          const row = rowById(view.root, ids[cur]!);
          row.focus();
          const old = oldRowKeys(key, cur, n);
          const prevented = row.dispatch("keydown", { key });
          const label = `n=${n} cur=${cur} key=${JSON.stringify(key)}`;
          assert.equal(prevented, old.handled, `dispatch handling — ${label}`);
          const expected = old.target === undefined ? ids[cur] : ids[old.target];
          assert.equal(view.document.activeElement?.dataset.rowId, expected, `focused row — ${label}`);
        }
      }
    }
  });
});
