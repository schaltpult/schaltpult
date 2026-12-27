// Messages refactor 3B: the chat aggregate passes every agent-authored text it puts
// into a row (stderr, crash output, prompt-failure detail) through the connection's
// redactor. Fake process, real aggregate, real secretRedactor.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { secretRedactor } from "../src/util/secretRedactor.js";
import { agentRowsUnder } from "./support/agentRowsFixture.js";

const ARG_SECRET = "--token=ARG-SECRET-VALUE";
const ENV_SECRET = "ENV-SECRET-VALUE";
const DEFINITION = { command: "mock", args: ["run", ARG_SECRET], env: { API_KEY: ENV_SECRET } };
const LEAK = `connecting with ${ARG_SECRET} and key ${ENV_SECRET} done`;

describe("agent rows are redacted (3B)", () => {
  it("stderr, crash and prompt-failure rows never carry a launched argument or environment value", async () => {
    const rows = await agentRowsUnder({
      agentDefinition: DEFINITION,
      hostDeps: { redact: secretRedactor(DEFINITION) },
      leak: LEAK,
    });
    assert.deepEqual(rows.stderr, ["stderr: connecting with [redacted] and key [redacted] done"]);
    assert.deepEqual(rows.crash, ["crashed: connecting with [redacted] and key [redacted] done"]);
    assert.equal(rows.notices.length, 1);
    assert.match(rows.notices[0]!, /^The agent rejected the request\. rejected: connecting with \[redacted\] and key \[redacted\] done$/);
    assert.deepEqual(rows.settled, ["rejected: connecting with [redacted] and key [redacted] done"]);
    for (const text of [...rows.stderr, ...rows.crash, ...rows.notices, rows.redacted]) {
      assert.ok(!text.includes(ARG_SECRET) && !text.includes(ENV_SECRET) && !text.includes("ARG-SECRET"), `no secret in: ${text}`);
    }
    assert.equal(rows.redacted, "connecting with [redacted] and key [redacted] done");
  });

  it("a host with no redactor keeps the text as it was", async () => {
    const rows = await agentRowsUnder({ agentDefinition: DEFINITION, hostDeps: {}, leak: LEAK });
    assert.deepEqual(rows.stderr, [`stderr: ${LEAK}`]);
    assert.deepEqual(rows.crash, [`crashed: ${LEAK}`]);
    assert.equal(rows.redacted, LEAK);
  });

  it("the redactor lives in src/util and the server forwarding path is gone", () => {
    // N-5: src/server/secretRedactor.ts was a pure re-export shim and was deleted.
    assert.equal(existsSync(path.resolve(__dirname, "../../src/server/secretRedactor.ts")), false);
    assert.equal(secretRedactor({ args: ["ab", "longer-secret"] })("ab longer-secret"), "ab [redacted]", "values under 3 characters are not secrets");
  });
});
