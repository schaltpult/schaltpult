// UXR-02a: the consent card's collapsed argv disclosure. Renders the compiled
// webview bundle against the shared fake DOM — assertions target text and
// disclosure state, never full-DOM snapshots.

import assert from "node:assert/strict";
import { renderer, type Element } from "./support/fakeDom.js";

type Harness = ReturnType<typeof renderer>;

function pushConsent(r: Harness, args?: string[]): void {
  r.receive({
    t: "view",
    view: "consent",
    chatId: "k",
    agentName: "demo-agent",
    displayName: "Demo Agent",
    command: "demo-agent",
    ...(args !== undefined ? { args } : {}),
    localCodeWarning: "w",
    npxNote: null,
  });
}

function detailsOf(r: Harness): Element {
  const details = r.root.querySelector(".consent-argv");
  assert.ok(details, "details.consent-argv mounted");
  return details;
}

/** Depth-first subtree nodes, including the receiver. */
function subtree(el: Element): Element[] {
  return [el, ...el.children.flatMap(subtree)];
}

describe("consent argv disclosure", () => {
  it("renders one numbered verbatim line inside a collapsed native details", () => {
    const r = renderer(false);
    pushConsent(r, ["--flag"]);

    const details = detailsOf(r);
    assert.equal(details.hasAttribute("open"), false, "collapsed on first render");
    assert.equal(details.querySelector("summary")?.textContent, "Show launch arguments (1)");

    const lines = details.querySelectorAll(".argv-line");
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.querySelector(".argv-index")?.textContent, "1.");
    assert.equal(lines[0]!.querySelector(".argv-value")?.textContent, "--flag");
  });

  it("renders the zero case for an empty list", () => {
    const r = renderer(false);
    pushConsent(r, []);

    const details = detailsOf(r);
    assert.equal(details.querySelector("summary")?.textContent, "Show launch arguments (0)");
    const list = details.querySelector(".consent-argv-list")!;
    assert.equal(list.textContent, "No arguments");
    assert.equal(list.getAttribute("tabindex"), null, "empty body is not focusable");
    assert.equal(details.querySelectorAll(".argv-line").length, 0);
  });

  it("distinguishes an absent/malformed args field from a genuine empty list (36-WR-04)", () => {
    for (const bad of [undefined, "not-an-array", { 0: "--x" }] as unknown[]) {
      const r = renderer(false);
      r.receive({
        t: "view", view: "consent", chatId: "k", agentName: "demo-agent", displayName: "Demo Agent",
        command: "demo-agent", args: bad, localCodeWarning: "w", npxNote: null,
      });
      const details = detailsOf(r);
      assert.equal(details.querySelector("summary")?.textContent, "Show launch arguments",
        "no count is asserted when the field is missing");
      assert.equal(details.querySelector(".consent-argv-list")?.textContent, "Arguments unavailable",
        "never claims there is nothing to authorise");
      assert.equal(details.querySelectorAll(".argv-line").length, 0);
    }
  });

  it("keeps edge argument values byte-verbatim, one numbered line each", () => {
    const r = renderer(false);
    const args = ["--flag", "a b", "", "line\nbreak"];
    pushConsent(r, args);

    const details = detailsOf(r);
    assert.equal(details.querySelector("summary")?.textContent, "Show launch arguments (4)");
    const lines = details.querySelectorAll(".argv-line");
    assert.equal(lines.length, args.length, "empty argument keeps its own line");
    for (let i = 0; i < args.length; i++) {
      assert.equal(lines[i]!.querySelector(".argv-index")?.textContent, `${i + 1}.`);
      assert.equal(lines[i]!.querySelector(".argv-value")?.textContent, args[i]);
    }
    assert.equal(details.querySelector(".consent-argv-list")?.getAttribute("tabindex"), "0");
  });

  it("carries no argument value in markup, title, data or aria attributes", () => {
    const r = renderer(false);
    const args = ["--sentinel-one", "sentinel two"];
    pushConsent(r, args);

    for (const node of subtree(detailsOf(r))) {
      assert.equal(node.innerHTML, "", "argv never injected as markup");
      assert.equal(node.title, "", "argv never in title");
      const serialized = JSON.stringify(node.attrs) + JSON.stringify(node.dataset);
      for (const value of args) {
        assert.ok(!serialized.includes(value), `argv value leaked into attributes: ${value}`);
      }
    }
  });

  it("re-renders collapsed when the same consent view is pushed again", () => {
    const r = renderer(false);
    pushConsent(r, ["--flag"]);

    // Simulate a user expansion, then the host re-push.
    detailsOf(r).setAttribute("open", "");
    pushConsent(r, ["--flag"]);

    assert.equal(detailsOf(r).hasAttribute("open"), false, "no renderer-side open state survives");
  });
});

function pushConsentWithEnv(r: Harness, envKeys: unknown): void {
  r.receive({
    t: "view",
    view: "consent",
    chatId: "k",
    agentName: "demo-agent",
    displayName: "Demo Agent",
    command: "demo-agent",
    args: ["--flag"],
    envKeys,
    localCodeWarning: "w",
    npxNote: null,
  });
}

describe("consent card env key names", () => {
  it("renders one environment line listing the names on both presentations", () => {
    for (const presentation of ["native", "refreshed"] as const) {
      const r = renderer(false, {}, false, false, presentation);
      pushConsentWithEnv(r, ["ALPHA", "ZED"]);
      const card = r.root.find((el) => el.classList.contains("consent"))!;
      assert.ok(card, `${presentation}: consent card mounted`);
      assert.ok(text(card).includes("environment: ALPHA, ZED"), `${presentation}: env names line`);
    }
  });

  it("leaves the line out when there are no env keys or the field is absent", () => {
    for (const envKeys of [[], undefined] as unknown[]) {
      const r = renderer(false);
      pushConsentWithEnv(r, envKeys);
      const card = r.root.find((el) => el.classList.contains("consent"))!;
      assert.equal(text(card).includes("environment:"), false, "no empty environment line");
    }
  });
});

function text(el: Element): string {
  return el.textContent + el.children.map(text).join("");
}
