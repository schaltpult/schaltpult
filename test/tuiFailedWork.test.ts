// The failed-work controller of the terminal client.
import assert from "node:assert/strict";
import { createFailedWork } from "../src/tui/failedWork.js";
import type { HostMessage } from "../src/wire/protocol.js";
import { failedWorkFrame, failedWorkOutcomeFrame, type FailedWorkFrame } from "./support/frames.js";

describe("terminal client: failed work", () => {
  it("an undelivered message is asked for once after a reconnect, and a gone chat is named", () => {
    const posted: Record<string, unknown>[] = [];
    const told: string[] = [];
    const failed = createFailedWork({ chatId: () => "c1", post: message => { posted.push(message); }, recovered() {}, live: () => true, tell: text => { told.push(text); }, changed() {} });
    const receive = (frame: Extract<HostMessage, { t: "failed-work" | "failed-work-outcome" }>): void => failed.frames.get(frame.t)!.handle(frame);
    const rows: FailedWorkFrame["rows"] = [{ itemId: "i1", sequence: 1, text: "hello", attachments: [], outcome: "failed" }];
    receive(failedWorkFrame("c1", rows));
    failed.recover("i1");
    failed.recover("i1");
    assert.equal(posted.length, 1);
    const recoveryId = posted[0]!.recoveryId;
    if (typeof recoveryId !== "string") throw new Error("failed/recovery-state carries no recoveryId");
    failed.socketClosed();
    receive(failedWorkFrame("c1", rows, { live: true }));
    assert.equal(posted.length, 1, "only the snapshot asks");
    receive(failedWorkFrame("c1", rows));
    receive(failedWorkFrame("c1", rows));
    assert.deepEqual(posted.slice(1), [{ command: "failed/recovery-state", chatId: "c1", recoveryId }]);
    receive(failedWorkOutcomeFrame("c1", { kind: "pending", recoveryId, itemId: "i1" }));
    assert.equal(failed.first()?.busy, true);
    receive(failedWorkOutcomeFrame("c1", { kind: "refused", reason: "not-presented", recoveryId, itemId: "i1" }));
    assert.equal(failed.first()?.busy, false);
    assert.deepEqual(told, ["That conversation is no longer open. The failed message is still listed."]);
  });
});
