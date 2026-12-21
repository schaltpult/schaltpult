// Extracted from ./childHostParity.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 56-03 (D-06, G-PARITY): the shipped native hosts and the browser host build
// child rows and child strip facts through ONE module each. This suite proves
// equality against those modules on the real panel/coordinator harness and
// pins the single-source rule at the source level, so a later edit cannot fork
// the two hosts silently.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SOURCE = (path: string): string => readFileSync(join(process.cwd(), path), "utf8");

describe("child host parity: native overview row projection (56-03)", () => {

  it("delegates child rows to childRows.ts instead of carrying a local copy", () => {
    const source = SOURCE("src/agentOverview/coordinator.ts");
    assert.match(source, /from "\.\/childRows\.js"/, "coordinator imports the shared module");
    assert.match(source, /\bprojectChildRows\b/, "the publish path calls the shared projection");
    assert.equal(
      /\bfunction selectionPathOf\s*\(/.test(source),
      false,
      "no local selectionPathOf definition remains",
    );
    assert.equal(
      /\bfunction parentKeyOf\s*\(/.test(source),
      false,
      "no local parentKeyOf definition remains",
    );
  });
});
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";

const LOAD_CAPS = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true },
};

describe("child host parity: native panel strip facts (56-03)", () => {

  it("delegates child strip facts to childFactsView.ts instead of carrying a local builder", () => {
    const source = SOURCE("src/vscode/panel.ts");
    assert.match(source, /from "\.\.\/host\/childFactsView\.js"/, "panel imports the shared module");
    assert.match(source, /\bbuildChildFacts\b/, "childFactsOf delegates field construction");
    assert.equal(
      /\bconst HISTORICAL_BANNER_COPY\s*=/.test(source),
      false,
      "no local banner constant remains",
    );
  });
});
