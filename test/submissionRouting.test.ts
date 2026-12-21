// One host-neutral queue-vs-send decision for both submission hosts (queue-steer §10).

import assert from "node:assert/strict";
import { recordedSubmissionMode, routeSubmission } from "../src/application/submissionRouting.js";

describe("submission routing (queue-steer §10)", () => {
  it("routes idle sends directly and busy or FIFO-backed sends to the queue", () => {
    assert.equal(routeSubmission({ busyForSend: false, queueAvailable: true }), "send");
    assert.equal(routeSubmission({ busyForSend: true, queueAvailable: true }), "queue");
    assert.equal(routeSubmission({ busyForSend: false, queueAvailable: true, mode: "queue" }), "send");
    assert.equal(routeSubmission({ busyForSend: true, queueAvailable: true, mode: "queue" }), "queue");
  });

  it("keeps the direct path when the host has no queue port (busy was refused already)", () => {
    assert.equal(routeSubmission({ busyForSend: true, queueAvailable: false }), "send");
  });

  it("routes send-now directly on v2, to a next row while a request is in flight, and to queue on v1", () => {
    // v2 idle/no request: ordinary direct send even with waiting work.
    assert.equal(routeSubmission({ busyForSend: true, queueAvailable: true, mode: "send-now", protocolVersion: 2 }), "send");
    // v2 active turn with no in-flight request: immediate mid-turn send-now.
    assert.equal(routeSubmission({ busyForSend: true, queueAvailable: true, mode: "send-now", protocolVersion: 2, requestInFlight: true }), "next");
    // v1/unknown while busy: downgraded to a queue submission.
    assert.equal(routeSubmission({ busyForSend: true, queueAvailable: true, mode: "send-now", protocolVersion: 1 }), "queue");
    assert.equal(routeSubmission({ busyForSend: true, queueAvailable: true, mode: "send-now" }), "queue");
    assert.equal(routeSubmission({ busyForSend: true, queueAvailable: true, mode: "send-now", protocolVersion: 1, requestInFlight: true }), "queue");
    // v1 idle: ordinary direct send.
    assert.equal(routeSubmission({ busyForSend: false, queueAvailable: true, mode: "send-now", protocolVersion: 1 }), "send");
    // no queue port: never stores a next row.
    assert.equal(routeSubmission({ busyForSend: true, queueAvailable: false, mode: "send-now", protocolVersion: 2, requestInFlight: true }), "send");
  });

  it("records the effective mode (v1 busy send-now records queue)", () => {
    assert.equal(recordedSubmissionMode("send-now", "queue"), "queue");
    assert.equal(recordedSubmissionMode("send-now", "send"), "send-now");
    assert.equal(recordedSubmissionMode("send-now", "next"), "send-now");
    assert.equal(recordedSubmissionMode("queue", "send"), "queue");
  });
});
