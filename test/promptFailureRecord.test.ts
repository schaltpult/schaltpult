// S09-F9: the shared prompt-failure record context (operation = prompt).
import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { promptFailureRecord, recordText } from "../src/chat/agentMessages.js";
import { markPostRequest } from "../src/util/errors.js";

describe("prompt failure record (S09-F9)", () => {
  it("uses the response channel's v2 delivery outcome for a failed prompt", () => {
    const error = new RequestError(-32603, "overloaded");
    markPostRequest(error);
    const record = promptFailureRecord(error, "response", { agentName: "Claude Code", protocol: 2 });
    assert.equal(record.code, "prompt.not-sent");
    assert.equal(recordText(record.code, record.params), "Claude Code reported an error. The message was not sent.");
    assert.equal(record.detail, "overloaded");
  });

  it("uses the stop-reason channel for a turn that ran and failed", () => {
    const record = promptFailureRecord({ code: -32603, message: " rate limit exceeded " }, "stop-reason", {
      agentName: "Claude Code",
      protocol: 1,
    });
    assert.equal(record.code, "agent.error");
    assert.equal(recordText(record.code, record.params), "Claude Code reported an error.");
    assert.equal(record.detail, "rate limit exceeded");
  });
});
