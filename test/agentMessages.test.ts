// Messages refactor 4A: the pure part of what the aggregate says when the agent
// reports a failure (src/chat/agentMessages.ts).
import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import {
  agentFailureRecord,
  chatScope,
  noticeKey,
  noticeSeverity,
  recordKey,
  recordText,
  shortHash,
  stopReasonRecord,
  toneOf,
} from "../src/chat/agentMessages.js";
import { markPostRequest } from "../src/util/errors.js";

const CONTEXT = { agentName: "Claude Code", protocol: 1 as const };

describe("agent messages (4A)", () => {
  it("shortHash is stable, short and tells two texts apart", () => {
    assert.equal(shortHash("Slow"), shortHash("Slow"));
    assert.notEqual(shortHash("Slow"), shortHash("Fast"));
    assert.match(shortHash("anything at all"), /^[0-9a-z]{1,8}$/);
  });

  it("toneOf gives error and warning a row tone and nothing else one", () => {
    assert.equal(toneOf("error"), "error");
    assert.equal(toneOf("warning"), "warning");
    assert.equal(toneOf("info"), undefined);
    assert.equal(toneOf("success"), undefined);
  });

  describe("stop reasons", () => {
    it("known reasons keep their approved sentence and tone", () => {
      assert.equal(recordText(stopReasonRecord("refusal")!.code, undefined), "Turn ended: the agent declined this request.");
      assert.equal(recordText(stopReasonRecord("max_tokens")!.code, undefined), "Turn ended: token limit reached.");
      assert.equal(recordText(stopReasonRecord("max_turn_requests")!.code, undefined), "Turn ended: tool-call limit reached.");
    });

    it("an unknown reason says so instead of ending silently", () => {
      const record = stopReasonRecord("quota_exhausted")!;
      assert.equal(record.code, "stop.unknown");
      assert.equal(recordText(record.code, record.params), "Turn ended (reason: quota_exhausted)");
    });

    it("end_turn, cancelled (its own notice), error (its own path) and a missing reason earn no record", () => {
      for (const reason of ["end_turn", "cancelled", "error", "", undefined]) {
        assert.equal(stopReasonRecord(reason), undefined, String(reason));
      }
    });
  });

  describe("agent failures", () => {
    it("a generic error after insertion (stop reason) says the agent reported an error, with its text as detail", () => {
      const record = agentFailureRecord({ code: -32603, message: " rate limit exceeded " }, { ...CONTEXT, channel: "stop-reason", operation: "prompt", protocol: 2 });
      assert.equal(record.code, "agent.error");
      assert.equal(recordText(record.code, record.params), "Claude Code reported an error.");
      assert.equal(record.detail, "rate limit exceeded");
    });

    it("a plain error object without a code keeps its message as the detail", () => {
      const record = agentFailureRecord({ message: "the agent failed" }, { ...CONTEXT, channel: "stop-reason", operation: "prompt" });
      assert.equal(record.code, "agent.error");
      assert.equal(record.detail, "the agent failed");
    });

    it("an error that carries nothing is the bare headline", () => {
      const record = agentFailureRecord(undefined, { ...CONTEXT, channel: "stop-reason", operation: "prompt" });
      assert.equal(record.code, "agent.error");
      assert.equal(record.detail, undefined);
    });

    it("an error response to a v2 prompt means the message was not sent", () => {
      const error = new RequestError(-32603, "overloaded");
      markPostRequest(error);
      const record = agentFailureRecord(error, { ...CONTEXT, channel: "response", operation: "prompt", protocol: 2 });
      assert.equal(record.code, "prompt.not-sent");
      assert.equal(recordText(record.code, record.params), "Claude Code reported an error. The message was not sent.");
      assert.equal(record.detail, "overloaded");
    });

    it("an error response to a v1 prompt may have run: delivery stays uncertain", () => {
      const error = new RequestError(-32603, "overloaded");
      markPostRequest(error);
      const record = agentFailureRecord(error, { ...CONTEXT, channel: "response", operation: "prompt", protocol: 1 });
      assert.equal(record.code, "prompt.uncertain");
      assert.equal(recordText(record.code, record.params), "Claude Code reported an error. It is not known whether the message was sent.");
    });

    it("the standard codes keep their own headline, whatever the delivery outcome", () => {
      const rejected = new RequestError(-32602, "bad params");
      markPostRequest(rejected);
      assert.equal(agentFailureRecord(rejected, { ...CONTEXT, channel: "response", operation: "prompt" }).code, "agent.rejected-request");
      const auth = new RequestError(-32000, "log in");
      markPostRequest(auth);
      assert.equal(agentFailureRecord(auth, { ...CONTEXT, channel: "response", operation: "prompt", protocol: 2 }).code, "agent.auth-required");
    });
  });

  describe("keys", () => {
    it("a record merges per code, chat, turn and text, and a child keys apart from its root", () => {
      const root = chatScope("c1");
      const child = chatScope("c1", "k1");
      assert.equal(recordKey("agent.error", root, 3, "rate limit"), recordKey("agent.error", root, 3, "rate limit"));
      assert.notEqual(recordKey("agent.error", root, 3, "rate limit"), recordKey("agent.error", root, 4, "rate limit"));
      assert.notEqual(recordKey("agent.error", root, 3, "rate limit"), recordKey("agent.error", root, 3, "quota"));
      assert.notEqual(recordKey("agent.error", root, 3, "x"), recordKey("agent.error", child, 3, "x"));
      assert.match(recordKey("agent.error", root, 3, "x"), /^agent\.error:c1:3:/);
    });

    it("a notice merges by the hash of its title", () => {
      const scope = chatScope("c1");
      assert.equal(noticeKey(scope, "Slow"), noticeKey(scope, "Slow"));
      assert.notEqual(noticeKey(scope, "Slow"), noticeKey(scope, "Fast"));
      assert.notEqual(noticeKey(scope, "Slow"), noticeKey(chatScope("c1", "k"), "Slow"));
    });

    it("an unknown notice severity is info", () => {
      assert.equal(noticeSeverity("warning"), "warning");
      assert.equal(noticeSeverity("error"), "error");
      assert.equal(noticeSeverity("info"), "info");
      assert.equal(noticeSeverity("mystery"), "info");
      assert.equal(noticeSeverity(undefined), "info");
    });
  });
});
