// Extracted from ./focusable.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// S-6: one focusable-element query shared by the shell drawer focus trap and
// the webapp's focus-return paths. The selector and visibility predicate are
// pinned here so the two call sites cannot drift apart.

import assert from "node:assert/strict";
import { Element } from "./support/fakeDom.js";
import { focusableIn } from "../src/webapp/focusable.js";

const PINNED_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function containerOf(nodes: Element[], seen: string[] = []): ParentNode {
  return {
    querySelectorAll(selector: string): Element[] {
      seen.push(selector);
      return nodes;
    },
  } as unknown as ParentNode;
}

describe("focusableIn (S-6)", () => {

  it("queries with the selector both surfaces pinned", () => {
    const seen: string[] = [];
    focusableIn(containerOf([], seen));
    assert.deepEqual(seen, [PINNED_SELECTOR]);
  });
});
