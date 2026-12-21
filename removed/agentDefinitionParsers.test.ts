// D-7 characterisation: the agent-definition rules live in four callers with
// deliberately different outcomes. This table pins each caller's exact result
// (ok flag, text, output value and key order) before they share a parser.
// Decision 2: the catalog keeps coercing args; the forms keep rejecting them.

import assert from "node:assert";
import { EXPECTED_OUTCOMES } from "./fixtures/agentDefinitionParsers.golden.js";
import {
  PARSER_CALLERS,
  PARSER_ROWS,
  outcomeOf,
} from "./support/agentDefinitionParserMatrix.js";

describe("D-7 agent-definition parser characterisation", () => {
  for (const caller of PARSER_CALLERS) {
    it(`${caller}: every matrix row keeps its pre-migration outcome`, () => {
      const expected = EXPECTED_OUTCOMES[caller];
      assert.ok(expected, `golden outcomes for ${caller} are missing`);
      for (const row of PARSER_ROWS) {
        assert.equal(outcomeOf(caller, row.input), expected[row.id], `${caller} / ${row.id}`);
      }
    });
  }
});
