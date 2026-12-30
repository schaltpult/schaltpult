// Stage 2 left-pane folds in the browser shell, through the shared fake DOM:
// headings are toggles inside their h2, the grid state follows the fold,
// search expands Running without changing the saved fold, and the stored split
// survives folding.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { toggleFold } from "../src/client/folds.js";
import { loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

type ShellLike = {
  regions: {
    rail: Element;
    agents: Element;
    agentsMount: Element;
    running: Element;
    runningMount: Element;
    agentsHeading: Element;
    agentsToggle: Element;
    agentsPlain: Element;
    runningHeading: Element;
    runningToggle: Element;
    runningPlain: Element;
    railSplit: Element;
  };
  sizes(): { agentsHeight: number | null; railWidth: number; filesWidth: number; filesOpen: boolean };
  setSizes(next: { agentsHeight: number | null; railWidth: number; filesWidth: number; filesOpen: boolean }): void;
  setFolds(folds: ReadonlySet<string>): void;
  setSearchOpen(open: boolean): void;
  dispose(): void;
};

function setup() {
  const ctx = minimalContext();
  const calls: string[] = [];
  let folds = new Set<string>();
  const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webapp/shell.js")) as {
    createShell(args: { root: Element; on: { onToggleFold?: (id: string) => void } }): ShellLike;
  };
  const shell = createShell({
    root: ctx.root,
    on: {
      onToggleFold: id => {
        calls.push(id);
        folds = toggleFold(folds, id);
        shell.setFolds(folds);
      },
    },
  });
  return { ctx, shell, calls, folds: () => folds };
}

const byId = (root: Element, id: string): Element | undefined => root.find(node => node.id === id);

describe("left pane folds (fake DOM shell)", () => {
  it("puts quiet disclosure toggles inside both h2 headings, with exact accessible names", () => {
    const { ctx, shell, calls, folds } = setup();
    const { agentsHeading, agentsToggle, runningHeading, runningToggle } = shell.regions;
    assert.equal(agentsHeading.tag, "h2");
    assert.equal(runningHeading.tag, "h2");
    assert.ok(agentsHeading.children.includes(agentsToggle));
    assert.ok(runningHeading.children.includes(runningToggle));

    assert.equal(agentsToggle.getAttribute("aria-label"), "Agents");
    assert.equal(runningToggle.getAttribute("aria-label"), "Chats");
    assert.equal(agentsToggle.getAttribute("aria-controls"), "agents-body");
    assert.equal(runningToggle.getAttribute("aria-controls"), "running-body");
    assert.equal(agentsToggle.getAttribute("aria-expanded"), "true");
    assert.equal(runningToggle.getAttribute("aria-expanded"), "true");
    assert.equal(agentsToggle.dataset.key, "fold:agents");
    assert.equal(runningToggle.dataset.key, "fold:chats");
    assert.ok(agentsToggle.children.some(child => child.tag === "svg" && child.getAttribute("aria-hidden") === "true"));
    assert.ok(agentsToggle.className.split(/\s+/).includes("fold-toggle"));
    assert.equal(byId(ctx.root, "agents-body"), shell.regions.agentsMount);
    assert.equal(byId(ctx.root, "running-body"), shell.regions.runningMount);

    // Search and New stay beside the Running toggle, outside it and outside the h2.
    const head = runningHeading.parent!;
    assert.equal(runningHeading.children.some(child => child.id === "running-search"), false);
    assert.ok(head.children.some(child => child.id === "running-search"));
    assert.ok(head.children.some(child => child.id === "running-new"));

    // The whole toggle stays focused across the click; the handler gets the fold id.
    agentsToggle.focus();
    agentsToggle.click();
    assert.equal(ctx.document.activeElement, agentsToggle);
    assert.deepEqual(calls, ["agents"]);
    assert.deepEqual([...folds()], ["agents"]);
    assert.equal(agentsToggle.getAttribute("aria-expanded"), "false");
    assert.equal(agentsToggle.hidden, false, "the toggle itself stays; only the body goes");
  });

  it("has one row template per fold state and hides the split when either pane folds", () => {
    const { shell } = setup();
    const { rail, agentsMount, runningMount, railSplit } = shell.regions;
    assert.equal(rail.dataset.paneLayout, "split");
    assert.equal(railSplit.hidden, false);

    shell.setFolds(new Set(["agents"]));
    assert.equal(rail.dataset.paneLayout, "agents-folded");
    assert.equal(agentsMount.hidden, true);
    assert.equal(runningMount.hidden, false);
    assert.equal(railSplit.hidden, true);
    assert.equal(shell.regions.agents.dataset.folded, "true");
    assert.equal(shell.regions.running.dataset.folded, "false");

    shell.setFolds(new Set(["chats"]));
    assert.equal(rail.dataset.paneLayout, "chats-folded");
    assert.equal(agentsMount.hidden, false);
    assert.equal(runningMount.hidden, true);
    assert.equal(railSplit.hidden, true);
    assert.equal(shell.regions.agentsToggle.getAttribute("aria-expanded"), "true");
    assert.equal(shell.regions.runningToggle.getAttribute("aria-expanded"), "false");

    shell.setFolds(new Set(["agents", "chats"]));
    assert.equal(rail.dataset.paneLayout, "both-folded");
    assert.equal(agentsMount.hidden, true);
    assert.equal(runningMount.hidden, true);
    assert.equal(railSplit.hidden, true);

    shell.setFolds(new Set());
    assert.equal(rail.dataset.paneLayout, "split");
    assert.equal(agentsMount.hidden, false);
    assert.equal(runningMount.hidden, false);
    assert.equal(railSplit.hidden, false);
  });

  it("never changes the stored agentsHeight while folding and restores it on unfold", () => {
    const { ctx, shell } = setup();
    // The fake rail has no layout; give it a real height so the 420px split is in range.
    shell.regions.rail.offsetHeight = 900;
    shell.setSizes({ ...shell.sizes(), agentsHeight: 420 });
    assert.equal(shell.sizes().agentsHeight, 420);
    // The CSS variable is how the layout reads the stored split.
    assert.match(ctx.root.style["--agents-height"] ?? "", /^420px$/);
    shell.setFolds(new Set(["agents"]));
    assert.equal(shell.sizes().agentsHeight, 420);
    shell.setFolds(new Set(["chats"]));
    assert.equal(shell.sizes().agentsHeight, 420);
    shell.setFolds(new Set(["agents", "chats"]));
    assert.equal(shell.sizes().agentsHeight, 420);
    shell.setFolds(new Set());
    assert.equal(shell.sizes().agentsHeight, 420);
    assert.match(ctx.root.style["--agents-height"] ?? "", /^420px$/);
  });

  it("search expands Chats and shows its results without changing the saved fold", () => {
    const { shell } = setup();
    shell.setFolds(new Set(["agents", "chats"]));
    assert.equal(shell.regions.rail.dataset.paneLayout, "both-folded");

    shell.setSearchOpen(true);
    // Saved fold and aria remain folded, the body stays hidden, but Running's
    // row gets the free height for the search results outside the body.
    assert.equal(shell.regions.runningToggle.getAttribute("aria-expanded"), "false");
    assert.equal(shell.regions.runningMount.hidden, true);
    assert.equal(shell.regions.railSplit.hidden, true);
    assert.equal(shell.regions.rail.dataset.paneLayout, "agents-folded");

    shell.setSearchOpen(false);
    assert.equal(shell.regions.rail.dataset.paneLayout, "both-folded");
    assert.equal(shell.regions.runningToggle.getAttribute("aria-expanded"), "false");
    assert.equal(shell.regions.runningMount.hidden, true);

    // Only Running folded and search open keeps Agents at its split size.
    shell.setFolds(new Set(["chats"]));
    shell.setSearchOpen(true);
    assert.equal(shell.regions.rail.dataset.paneLayout, "chats-wide");
    assert.equal(shell.regions.runningToggle.getAttribute("aria-expanded"), "false");
    shell.setSearchOpen(false);
    assert.equal(shell.regions.rail.dataset.paneLayout, "chats-folded");
  });
});
