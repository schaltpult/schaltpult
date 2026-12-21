// 56-15 (SUB-01, T-56-43): a real standalone server launching the subagent
// fixture delivers an initialize whose clientCapabilities carry subagents as
// an empty object plus both elicitation members. The fixture records the
// received capabilities in its marker file, so the assertion is agent-side,
// not the host's own claim. Every spawned server/agent is disposed
// (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { startChildServer, type ChildServer } from "./support/childServerHarness.js";

describe("server child capability (56-15, T-56-43)", () => {
  let server: ChildServer | undefined;

  beforeEach(async function () {
    this.timeout(60_000);
    server = await startChildServer();
    const client = await server.connect();
    await server.selectProject();
    await server.launch(client, "subagent");
    await server.waitForChildMarker(
      lines => lines.some(line => line.startsWith("initialize-caps ")),
      "initialize caps",
    );
  });

  afterEach(async () => {
    await server?.dispose();
    server = undefined;
  });

  it("delivers subagents and the elicitation members to a real agent", async () => {
    const lines = await server!.childMarkerLines();
    const marker = lines.find(line => line.startsWith("initialize-caps "));
    assert.ok(marker !== undefined, `no initialize-caps marker (lines: ${JSON.stringify(lines)})`);
    const capabilities = JSON.parse(marker.slice("initialize-caps ".length)) as Record<string, unknown>;
    assert.deepEqual(capabilities.subagents, {});
    assert.deepEqual(capabilities.elicitation, { form: {}, url: {} });
    const auth = capabilities.auth as { terminal?: boolean } | undefined;
    assert.notEqual(auth?.terminal, true, "the browser never advertises terminal auth");
  });
});
