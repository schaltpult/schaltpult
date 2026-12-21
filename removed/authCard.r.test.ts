// Extracted from ./authCard.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 46-02 (AUTH-02/AUTH-03): the host-composed auth card DTO. Deterministic
// component/byte assertions — method filtering, literal argv order, env
// overlay precedence with source tags, and the POSIX-quoted copy block.

import assert from "node:assert/strict";
import type { AuthMethodView } from "../src/connection/initializeTypes.js";
import { buildAuthCard, type AuthCardChat } from "../src/server/authCard.js";
import type { StandaloneAuthDescription } from "../src/server/standaloneAuth.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";

const agentMethod = (id: string, name: string, description?: string): AuthMethodView => ({
  id,
  name,
  type: "agent",
  ...(description !== undefined ? { description } : {}),
});

const terminalMethod = (over: Partial<AuthMethodView> = {}): AuthMethodView => ({
  id: "terminal-login",
  name: "Terminal login",
  type: "terminal",
  ...over,
});

const agentDefinition: AgentDefinition = {
  command: "/opt/agent/bin/agent",
  args: ["serve", "--stdio"],
  env: { SHARED: "recipe", ONLY_RECIPE: "r1" },
  displayName: "Agent",
};

const chat = (over: Partial<AuthCardChat> = {}): AuthCardChat => ({
  agentDefinition: () => agentDefinition,
  cwd: "/workspace/my repo",
  ...over,
});

const description = (over: Partial<StandaloneAuthDescription> = {}): StandaloneAuthDescription => ({
  state: "waiting-pick",
  methodIds: ["agent-login"],
  methods: [agentMethod("agent-login", "Agent login")],
  terminalMethods: [],
  retainedEstablishment: false,
  ...over,
});

describe("auth card DTO (46-02)", () => {

  it("is deterministic across calls (identical DTO bytes)", () => {
    const flow = description({
      state: "manual-waiting",
      methods: [],
      methodIds: [],
      terminalMethods: [terminalMethod({ args: ["--login"], env: { SHARED: "method" } })],
      retainedEstablishment: true,
    });
    assert.deepEqual(buildAuthCard("chat-1", flow, chat()), buildAuthCard("chat-1", flow, chat()));
  });
});
