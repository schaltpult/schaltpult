import assert from "node:assert/strict";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import { createChatApplication } from "../src/application/chatApplication.js";
import { noopLog } from "../src/util/log.js";

describe("chat application composition", () => {

  it("keeps consent and registries independent", async () => {
    const entry = { name: "agent", agentDefinition: { command: "agent", args: [] } };
    const make = (allowed: boolean) => createChatApplication({
      registry: createChatRegistry(),
      catalog: () => [entry],
      consent: { has: () => allowed },
      resolveCwd: async () => ({ dir: "/project" }),
      createHostDeps: () => { throw new Error("setup refused"); },
      log: noopLog,
    });
    const denied = make(false);
    const allowed = make(true);
    assert.equal("attach" in denied.service, false);
    assert.equal(denied.service.attachmentState(), "attached");
    assert.equal((await denied.service.startConversation(entry)).status, "consent-required");
    await assert.rejects(allowed.service.startConversation(entry), /setup refused/);
    denied.dispose();
    allowed.dispose();
    assert.equal(denied.registry.all().length, 0);
    assert.equal(allowed.registry.all().length, 0);
    assert.notEqual(denied.registry, allowed.registry);
  });
});
