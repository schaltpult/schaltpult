// 17-03 Task 3 (QUEUE-04/08, UI-SPEC 🧪 backstop): live delivery through the
// real chat aggregate on the mock agent — cancelled-settle delivery of the
// queued head, one item per settle, delivery-time-only echo, and the
// attachment-bearing backstop (a queued attach delivers the SAME user row as
// a live attach-send). CancellationSettlement.test.ts fixture analog;
// `await chat.dispose()` on every path (mocha-hang rule).

import { cancelCapturedTurn } from "./support/capturedCancel.js";
import assert from "node:assert/strict";
import type { PromptResponse } from "@agentclientprotocol/sdk/unstable";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { createMockAgent, SOAK_IMAGE_PNG_BASE64 } from "./mocks/agent.js";
import { settleTicks } from "./support/ticks.js";
import { waitFor } from "./support/waitFor.js";
import { deferred } from "./support/deferred.js";
import { aggregateFixture } from "./support/aggregateFixture.js";


/** One deferred gate per session/prompt — every turn settles explicitly. */
function fixture() {
  const responses: { promise: Promise<PromptResponse>; resolve: (r: PromptResponse) => void }[] = [];
  const ops: OutEnvelope[] = [];
  const queuedChanges: { count: number }[] = [];
  // 17-03 backstop: the image attachment needs promptCapabilities.image.
  const mock = createMockAgent({
    initialize: {
      protocolVersion: 1,
      agentCapabilities: { promptCapabilities: { image: true } },
      agentInfo: { name: "mock", version: "0" },
      authMethods: [],
    },
    prompt: () => {
      const g = deferred<PromptResponse>();
      const entry = { promise: g.promise, resolve: g.resolve };
      responses.push(entry);
      return g.promise;
    },
  });
  const f = aggregateFixture({
    mock,
    chatId: "c",
    agentDefinition: { command: "mock" },
    connectionLabel: "queue-e2e",
    onEnvelope: (op) => ops.push(structuredClone(op)),
    onQueuedChange: (projection) => { queuedChanges.push({ count: projection.count }); },
  });
  const userRows = (): Record<string, unknown>[] => ops
    .filter((e) => e.op.kind === "append" && e.op.item.type === "user")
    .map((e) => (e.op.kind === "append" ? e.op.item : undefined))
    .filter((i): i is NonNullable<typeof i> => i !== undefined) as unknown as Record<string, unknown>[];
  return { chat: f.chat, mock, responses, ops, queuedChanges, userRows, hooks: () => f.hooks() };
}

describe("promptQueue e2e (17-03 QUEUE-04/08 + backstop)", () => {
  it("Stop pauses the queue; Send queued drains the head and the NEXT settle delivers item 2 (one per settle)", async () => {
    const f = fixture();
    try {
      await f.chat.start();
      const turn1 = f.chat.prompt("turn one");
      await waitFor(() => f.mock.received.prompt.length === 1);
      f.chat.enqueuePrompt({ text: "q1" });
      f.chat.enqueuePrompt({ text: "q2" });
      assert.equal(f.chat.queuedProjection().count, 2, "two items queued host-side");
      assert.equal(f.userRows().length, 1, "echo only for the LIVE prompt so far");

      // Stop: session/cancel, then the prompt response settles cancelled.
      await cancelCapturedTurn(f.chat);
      await settleTicks(4);
      assert.equal(f.mock.received.cancel.length, 1, "session/cancel sent");
      f.responses[0]!.resolve({ stopReason: "cancelled" });
      await turn1;
      await settleTicks(8);
      assert.equal(f.mock.received.prompt.length, 1, "a paused queue sends nothing after settlement");
      assert.equal(f.chat.queuedProjection().count, 2);
      assert.equal(f.chat.queuedProjection().paused, true);

      // Send queued clears the pause; idle drains the head.
      assert.equal(f.chat.resumeQueue(), true);
      await waitFor(() => f.mock.received.prompt.length === 2);
      await settleTicks(4);
      assert.equal(f.chat.queuedProjection().count, 1);
      assert.equal(f.chat.queuedProjection().paused, undefined);
      assert.equal(f.userRows().length, 2, "head's user row appears at DELIVERY time");
      const delivered = f.mock.received.prompt[1]!.prompt.find((b) => (b as { type: string }).type === "text") as { text: string };
      assert.equal(delivered.text, "q1", "FIFO order preserved");

      // Item 2 waits for THIS turn's settle — never a second in-flight prompt.
      await settleTicks(6);
      assert.equal(f.mock.received.prompt.length, 2, "no second prompt before the next settle");
      f.responses[1]!.resolve({ stopReason: "end_turn" });
      await waitFor(() => f.mock.received.prompt.length === 3);
      await settleTicks(4);
      assert.equal(f.chat.queuedProjection().count, 0);
    } finally {
      await f.chat.dispose();
    }
  });

  it("no user row between queue accept and settle; no 'queued' timeline row EVER (QUEUE-08)", async () => {
    const f = fixture();
    try {
      await f.chat.start();
      const turn1 = f.chat.prompt("turn one");
      await waitFor(() => f.mock.received.prompt.length === 1);
      const before = f.userRows().length;
      f.chat.enqueuePrompt({ text: "held back" });
      await settleTicks(6);
      assert.equal(f.userRows().length, before, "delivery-time echo only — nothing on accept");
      const allItems = f.ops.flatMap((e) => (e.op.kind === "append" ? [e.op.item as { type?: string; text?: string }] : []));
      assert.equal(allItems.some((i) => i.type === "queued"), false, "no 'queued' row kind ever");
      assert.equal(
        allItems.some((i) => i.type !== "user" && typeof i.text === "string" && i.text.includes("held back")),
        false,
        "queued text never leaks into a non-user row",
      );
      f.responses[0]!.resolve({ stopReason: "end_turn" });
      await turn1;
      await waitFor(() => f.userRows().length === before + 1);
    } finally {
      await f.chat.dispose();
    }
  });

  it("backstop (UI-SPEC 🧪): an attachment-bearing queued item delivers the SAME user row as a live attach-send", async () => {
    const f = fixture();
    try {
      await f.chat.start();
      const imageDraft = {
        id: "att-img", name: "shot.png", kind: "image",
        bytes: Uint8Array.from(Buffer.from(SOAK_IMAGE_PNG_BASE64, "base64")),
        mimeType: "image/png",
      } as AttachmentDraft;
      // Live attach-send first: records the reference row shape.
      const live = f.chat.prompt("attach send", [imageDraft]);
      await waitFor(() => f.responses.length === 1, "session/prompt arrived for the live attach-send");
      f.responses[0]!.resolve({ stopReason: "end_turn" });
      await live;
      await settleTicks(4);
      // 25-01 (FIX-04): each send stamps its own accept-time clock value;
      // the row shape is what must match.
      const strip = (row: Record<string, unknown>): Record<string, unknown> => {
        const { id: _id, createdAt: _createdAt, createdAtLabel: _createdAtLabel, ...rest } = row;
        return rest;
      };
      const liveRow = strip(f.userRows().at(-1)!);
      assert.equal((liveRow.attachments as unknown[] | undefined)?.length, 1, "reference row carries the image attachment");

      // Queue an attachment-bearing item during the next turn, then settle
      // (cancelled — the mandate case) and compare the delivered rows.
      const turn2 = f.chat.prompt("turn two");
      await waitFor(() => f.responses.length === 2, "session/prompt arrived for turn two");
      f.chat.enqueuePrompt({ text: "attach send", attachments: [imageDraft] });
      f.responses[1]!.resolve({ stopReason: "cancelled" });
      await turn2;
      // Wait on the DELIVERED ECHO (delivery-time echo rule), not just the
      // request — the row is the assertion's subject.
      await waitFor(() => f.userRows().filter((row) => row.text === "attach send").length === 2);
      const queuedRow = strip(f.userRows().filter((row) => row.text === "attach send").at(-1)!);
      assert.deepEqual(queuedRow, liveRow,
        "delivered queued-attach user row is identical to a live attach-send's row");
    } finally {
      await f.chat.dispose();
    }
  });
});
