// 16-01 (IMG-06): tri-path determinism e2e — path 1 (live mock-agent
// streaming) and path 3 (session/load replay) through the REAL ChatAggregate
// over createMockAgent, converging byte-identically on the unit path's item
// stream. Assertions land on the COMMITTED snapshot() (HIST-08), never
// intermediate frames. Teardown always closes the chat (mocha-hang rule).

import assert from "node:assert/strict";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, SOAK_IMAGE_PNG_BASE64 } from "../mocks/agent.js";
import { unitPathItems, type Fixture as ImageFixture } from "./determinismFixtures.js";
import { makeTreeFixture } from "../support/sessionTreeHarness.js";
import { settle } from "../support/ticks.js";

/** Determinism mock: advertises loadSession (NOT soakInitializeResponse —
 * that advertises resume only, Pitfall 7). */
function determinismInitialize() {
  return {
    ...DEFAULT_INITIALIZE_RESPONSE,
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  };
}

/** The live turn's prompt echo consumes a reducer sequence number before
 * the image row — normalize ids so byte equality is over content, not seq.
 * 25-01 (FIX-04): accept-time stamps are host-clock values; the aggregate path
 * cannot inject a clock, so strip them symmetrically on both sides. */
function stripIds(items: { id: string; createdAt?: number; createdAtLabel?: string }[]): unknown[] {
  return items.map(({ id, createdAt: _createdAt, createdAtLabel: _createdAtLabel, ...rest }) =>
    ({ ...rest, id: "normalized" }));
}

describe("16-01 IMG-06 image replay e2e (live vs session/load)", () => {
  // reject rows ride the same e2e paths — every path must produce the same
  // labeled placeholder (budget-ordering rejects are unit-only, Pitfall 4)
  const fixtures: ImageFixture[] = [
    { id: "png-real-encoder", block: { type: "image", data: SOAK_IMAGE_PNG_BASE64, mimeType: "image/png" } },
    {
      id: "svg-payload",
      block: {
        type: "image",
        mimeType: "image/png",
        data: Buffer.from("<svg onload=\"alert(1)\"></svg>", "utf8").toString("base64"),
      },
    },
  ];
  for (const fixture of fixtures) {
    it(`live path: streamed agent_message_chunk image block commits the unit item stream (${fixture.id})`, async () => {
      const mock = createMockAgent({ initialize: determinismInitialize() });
      const f = makeTreeFixture(mock, "chat-1");
      try {
        await f.chat.start();
        // A live turn needs a bound session: the first prompt creates it
        // (chatId-owned echo row appended). The image-frame convergence is
        // asserted on the image-family rows the paths own.
        await f.chat.prompt("hello");
        mock.emitSessionUpdate("s1", {
          sessionUpdate: "agent_message_chunk",
          messageId: "m1",
          content: fixture.block as { type: string },
        } as SessionUpdate);
        await settle();
        await settle();
        assert.deepEqual(
          stripIds(f.chat.snapshot().items.filter((i) => i.type === "image" || i.type === "placeholder")),
          stripIds(unitPathItems(fixture)),
        );
      } finally {
        await f.chat.close();
      }
    });

    it(`replay path: session/load replay commits the same item stream (${fixture.id})`, async () => {
      const mock = createMockAgent({
        initialize: determinismInitialize(),
        loadSession: async () => {
          mock.emitSessionUpdate("sess-9", {
            sessionUpdate: "agent_message_chunk",
            messageId: "m1",
            content: fixture.block as { type: string },
          } as SessionUpdate);
          await settle();
          return {};
        },
      });
      const f = makeTreeFixture(mock, "chat-1");
      try {
        await f.chat.loadExisting("sess-9");
        assert.deepEqual(stripIds(f.chat.snapshot().items), stripIds(unitPathItems(fixture)));
      } finally {
        await f.chat.close();
      }
    });
  }
});
