// Focused tests for the shared restore capability/auth fixtures.

import assert from "node:assert/strict";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import {
  LOAD_AUTH_CAPS,
  LOAD_CAPS,
  loadAuthMock,
  reconnectWithAuth,
  RESUME_CAPS,
  startedTreeFixture,
} from "./support/restoreFixtures.js";
import { makeTreeFixture, waitFor } from "./support/sessionTreeHarness.js";

describe("support/restoreFixtures", () => {
  it("exports the load/resume/auth capability sets and builds a gated mock with overrides", async () => {
    assert.equal((LOAD_CAPS.agentCapabilities as { loadSession?: boolean }).loadSession, true);
    assert.deepEqual(RESUME_CAPS.agentCapabilities, { sessionCapabilities: { resume: {} } });
    assert.equal(LOAD_AUTH_CAPS, LOAD_CAPS);
    assert.equal(DEFAULT_INITIALIZE_RESPONSE.protocolVersion, LOAD_CAPS.protocolVersion);
    const custom = makeTreeFixture(loadAuthMock({ initialize: RESUME_CAPS }), "resume-caps-test");
    try {
      await custom.chat.start();
      await custom.chat.prompt("root turn");
      await custom.chat.reconnect();
      await waitFor(() => custom.mock.received.resume.length === 1, "resume observed");
    } finally {
      await custom.dispose();
    }
  });

  it("startedTreeFixture starts the chat and prompts the root turn", async () => {
    const f = await startedTreeFixture("restore-fixture-test");
    try {
      assert.equal(f.mock.received.prompt.length, 1);
      assert.equal(f.mock.received.prompt[0]!.sessionId, "s1");
      assert.equal(f.spawnCount(), 1);
    } finally {
      await f.dispose();
    }
  });

  it("reconnectWithAuth reconnects and authenticates a gated restore", async () => {
    const mock = loadAuthMock();
    const f = makeTreeFixture(mock, "restore-auth-test");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      await reconnectWithAuth(f);
      assert.equal(mock.received.authenticate.length, 1);
      assert.equal(mock.received.authenticate[0]!.methodId, "mock-login");
    } finally {
      await f.dispose();
    }
  });
});
