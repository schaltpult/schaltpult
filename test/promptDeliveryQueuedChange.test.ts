// 8D2 (R-1): onQueuedChange notification order characterisation through the
// promptDelivery module's public surface with a fake ctx.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type { PromptResult } from "../src/protocol/peer.js";
import type { PeerCapabilities } from "../src/connection/initializeTypes.js";
import { AttachmentSendError } from "../src/attachments/blockBuilder.js";
import { PromptTooLargeError } from "../src/attachments/promptBudget.js";
import { PromptHeldError } from "../src/chat/queueDelivery.js";
import { recordingOwner } from "./support/submissionOwner.js";
import { settle, until } from "./support/ticks.js";
import {
  compactQueued,
  HELD_CANCEL_CAPABILITIES,
  makeHarness,
  states,
  type Harness,
} from "./support/promptDeliveryFixture.js";

describe("promptDelivery onQueuedChange order (characterisation)", () => {
  it("records enqueue and idle drain in order", async () => {
    const h = makeHarness({ version: 1 });
    h.delivery.enqueuePrompt({ text: "one" });
    await settle();
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|one:-",
      "0|delivered|-|",
    ]);
    assert.deepEqual(h.records.delivered, ["one"]);
  });

  it("records a v2 handoff delivering, sent, then cleared after the response", async () => {
    const h = makeHarness({ version: 2 });
    let resolvePrompt: ((result: PromptResult) => void) | undefined;
    h.owner.connection!.peer.prompt = () => new Promise<PromptResult>((resolve) => {
      resolvePrompt = resolve;
    });
    h.delivery.enqueuePrompt({ text: "handoff", owner: recordingOwner("act-1", h.records) });
    await until(() => resolvePrompt !== undefined, "the queued prompt request");
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|handoff:-",
      "0|delivered|-|",
      "0|delivered|-|handoff:delivering",
      "0|delivered|-|handoff:sent",
    ]);
    resolvePrompt!({ accepted: { messageId: "m1" }, completion: "state" });
    await settle();
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|handoff:-",
      "0|delivered|-|",
      "0|delivered|-|handoff:delivering",
      "0|delivered|-|handoff:sent",
      "0|delivered|-|",
    ]);
  });

  it("records a held-prompt cancel as a removed row with no settlement", async () => {
    const h = makeHarness({ version: 2, capabilities: HELD_CANCEL_CAPABILITIES });
    let rejectPrompt: ((error: unknown) => void) | undefined;
    h.owner.connection!.peer.prompt = () => new Promise<PromptResult>((_resolve, reject) => {
      rejectPrompt = reject;
    });
    const projection = h.delivery.enqueuePrompt({ text: "withdraw-me", owner: recordingOwner("act-w", h.records) });
    const id = projection.items[0]!.id;
    await until(() => rejectPrompt !== undefined, "the queued prompt request");
    assert.equal(h.delivery.removeQueued(id), true);
    rejectPrompt!(new RequestError(-32800, "cancelled"));
    await settle();
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|withdraw-me:-",
      "0|delivered|-|",
      "0|delivered|-|withdraw-me:delivering:c",
      "0|delivered|-|withdraw-me:sent:c",
      "0|removed|-|",
    ]);
    assert.deepEqual(h.records.dropped, ["act-w"]);
    assert.deepEqual(h.records.settled, []);
    assert.deepEqual(h.records.failures, []);
  });

  it("records Stop pause and resume without draining a running v1 turn", async () => {
    const h = makeHarness({ version: 1, turn: "running" });
    h.delivery.enqueuePrompt({ text: "a" });
    h.delivery.enqueuePrompt({ text: "b" });
    h.delivery.pauseQueueOnStop(h.owner);
    assert.equal(h.delivery.resumeQueue(), true);
    await settle();
    assert.deepEqual(compactQueued(h.records.queued), [
      "1|enqueued|-|a:-",
      "2|enqueued|-|a:-,b:-",
      "2|paused|paused|a:-,b:-",
      "2|resumed|-|a:-,b:-",
    ]);
  });

  type FailureCell = {
    name: string;
    version: 1 | 2;
    capabilities?: PeerCapabilities;
    run: (h: Harness) => Promise<void>;
    expected: string[];
    check?: (h: Harness) => void;
  };

  const rejectPrompt = (h: Harness, error: unknown): void => {
    h.owner.connection!.peer.prompt = () => Promise.reject(error);
  };

  const failureCells: FailureCell[] = [
    {
      name: "hold",
      version: 1,
      run: async (h) => {
        rejectPrompt(h, new PromptHeldError("chat is not ready"));
        h.delivery.enqueuePrompt({ text: "hold-me" });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|hold-me:-",
        "0|delivered|-|",
        "1|-|-|hold-me:-",
      ],
    },
    {
      name: "hold",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new PromptHeldError("chat is not ready"));
        h.delivery.enqueuePrompt({ text: "hold-me", owner: recordingOwner("act-hold", h.records) });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|hold-me:-",
        "0|delivered|-|",
        "0|delivered|-|hold-me:delivering",
        "0|delivered|-|hold-me:sent",
        "0|delivered|-|",
        "1|-|-|hold-me:-",
      ],
      check: (h) => assert.deepEqual([h.records.settled, h.records.dropped], [[], []], "a hold is not a settlement"),
    },
    {
      name: "hold while disposed",
      version: 2,
      run: async (h) => {
        h.owner.connection!.peer.prompt = () => {
          h.setDisposed(true);
          return Promise.reject(new PromptHeldError("chat is not ready"));
        };
        h.delivery.enqueuePrompt({ text: "hold-disposed" });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|hold-disposed:-",
        "0|delivered|-|",
        "0|delivered|-|hold-disposed:delivering",
        "0|delivered|-|hold-disposed:sent",
        "0|delivered|-|",
      ],
    },
    {
      name: "owner-carrying refused",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32602, "agent refused"));
        h.delivery.enqueuePrompt({ text: "owned", owner: recordingOwner("act-o", h.records) });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|owned:-",
        "0|delivered|-|",
        "0|delivered|-|owned:delivering",
        "0|delivered|-|owned:sent",
        "0|delivered|-|",
        "0|failed|-|",
      ],
      check: (h) => assert.deepEqual(h.records.settled.map(({ actionId, outcome }) => ({ actionId, outcome })), [{ actionId: "act-o", outcome: "failed" }]),
    },
    {
      name: "owner-carrying cancelled",
      version: 1,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32800, "cancelled"));
        h.delivery.enqueuePrompt({ text: "owned-cancel", owner: recordingOwner("act-oc", h.records) });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|owned-cancel:-",
        "0|delivered|-|",
        "0|delivered|-|owned-cancel:delivering",
        "0|delivered|-|",
      ],
      check: (h) => {
        assert.deepEqual(h.records.delivered, ["owned-cancel"]);
        assert.deepEqual(h.records.settled.map(({ actionId, outcome }) => ({ actionId, outcome })), [{ actionId: "act-oc", outcome: "sent" }]);
      },
    },
    {
      name: "owner-carrying cancelled",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32800, "cancelled"));
        h.delivery.enqueuePrompt({ text: "owned-cancel", owner: recordingOwner("act-oc", h.records) });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|owned-cancel:-",
        "0|delivered|-|",
        "0|delivered|-|owned-cancel:delivering",
        "0|delivered|-|owned-cancel:sent",
        "0|delivered|-|",
        "0|failed|-|",
      ],
      check: (h) => assert.deepEqual(h.records.settled.map(({ actionId, outcome }) => ({ actionId, outcome })), [{ actionId: "act-oc", outcome: "failed" }]),
    },
    {
      name: "ownerless cancelled",
      version: 1,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32800, "cancelled"));
        h.delivery.enqueuePrompt({ text: "ownerless-cancel" });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|ownerless-cancel:-",
        "0|delivered|-|",
      ],
      check: (h) => assert.deepEqual(h.records.delivered, ["ownerless-cancel"]),
    },
    {
      name: "v2 restore",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new RequestError(-32800, "cancelled"));
        h.delivery.enqueuePrompt({ text: "ownerless-cancel" });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|ownerless-cancel:-",
        "0|delivered|-|",
        "0|delivered|-|ownerless-cancel:delivering",
        "0|delivered|-|ownerless-cancel:sent",
        "0|delivered|-|",
      ],
      check: (h) => {
        assert.deepEqual(h.records.failures, ["ownerless-cancel"]);
        assert.equal(h.records.rows.length, 1, "one prompt.failed record");
      },
    },
    {
      name: "too-large",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new PromptTooLargeError(40 * 1024 * 1024));
        h.delivery.enqueuePrompt({ text: "too-big" });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|too-big:-",
        "0|delivered|-|",
        "0|delivered|-|too-big:delivering",
        "0|delivered|-|too-big:sent",
        "0|delivered|-|",
      ],
      check: (h) => {
        assert.deepEqual(h.records.failures, ["too-big"]);
        assert.equal(h.records.rows.length, 1, "one prompt.failed record");
      },
    },
    {
      name: "fail-drop",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new Error("boom-plain"));
        h.delivery.enqueuePrompt({ text: "plain-fail" });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|plain-fail:-",
        "0|delivered|-|",
        "0|delivered|-|plain-fail:delivering",
        "0|delivered|-|plain-fail:sent",
        "0|delivered|-|",
      ],
      check: (h) => assert.equal(h.records.rows.length, 1, "one prompt.failed record"),
    },
    {
      name: "attachment fail-drop",
      version: 2,
      run: async (h) => {
        rejectPrompt(h, new AttachmentSendError([{ attachmentId: "a1", name: "x.png", reason: "not readable" }]));
        h.delivery.enqueuePrompt({ text: "att-fail" });
        await settle();
        await settle();
      },
      expected: [
        "1|enqueued|-|att-fail:-",
        "0|delivered|-|",
        "0|delivered|-|att-fail:delivering",
        "0|delivered|-|att-fail:sent",
        "0|delivered|-|",
      ],
      check: (h) => assert.equal(h.records.rows.length, 1, "one prompt.failed record"),
    },
  ];

  for (const cell of failureCells) {
    it(`settleQueuedFailure ${cell.name} (v${cell.version})`, async () => {
      const h = makeHarness({ version: cell.version, ...(cell.capabilities !== undefined ? { capabilities: cell.capabilities } : {}) });
      await cell.run(h);
      assert.deepEqual(compactQueued(h.records.queued), cell.expected);
      cell.check?.(h);
    });
  }

});
