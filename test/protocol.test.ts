// 54-02 (FILE-05/06): the captured-body host frames are a typed, inert wire
// contract. Pure source assertions on the type-only protocol module.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";

const source = () => readFileSync(path.resolve(__dirname, "../../src/wire/protocol.ts"), "utf8");

describe("captured-body protocol frames (54-02)", () => {

  it("carries exactly the bounded inert answer facts (diff and raw variants)", () => {
    const text = source();
    for (const fact of ["diffIndex", "field", "token", "kind"]) {
      assert.ok(text.includes(`${fact}:`), `answer frames must carry the inert fact ${fact}`);
    }
    assert.ok(/displayPath\??:/.test(text), "answer frames expose a bounded display-only path field");
    const answerStart = text.indexOf('t: "captured/answer"');
    const answer = text.slice(answerStart, text.indexOf("/** Body text crosses only on a handle resolve", answerStart));
    assert.ok(!/oldText\s*:/.test(answer), "answer frames never carry oldText");
    assert.ok(!/newText\s*:/.test(answer), "answer frames never carry newText");
    assert.ok(!answer.includes("oldTextPresent"), "the new-file fact travels on the body frame, not the answer");
  });
});
