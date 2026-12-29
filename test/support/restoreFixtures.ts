// Shared load/resume capability fixtures and restore setup for the subagent
// restore suites (one place for the advertised capabilities and auth gate).
import {
  createMockAgent,
  DEFAULT_INITIALIZE_RESPONSE,
  type MockAgent,
  type MockAgentOverrides,
} from "../mocks/agent.js";
import { makeTreeFixture, type TreeFixture } from "./sessionTreeHarness.js";

/** Advertises session/load (restoration plan = load). */
export const LOAD_CAPS = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true },
};

/** Advertises sessionCapabilities.resume (restoration plan = resume). */
export const RESUME_CAPS = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { sessionCapabilities: { resume: {} } },
};

/** Load capabilities plus the mock-login auth gate (the retriable restore). */
export const LOAD_AUTH_CAPS = LOAD_CAPS;

/** A mock agent advertising load + the mock-login gate; overrides replace fields. */
export function loadAuthMock(overrides: MockAgentOverrides = {}): MockAgent {
  return createMockAgent({
    initialize: LOAD_AUTH_CAPS,
    auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
    ...overrides,
  });
}

/** A tree fixture after `start` and the root `prompt("root turn")`. */
export async function startedTreeFixture(
  chatId: string,
  mock: MockAgent = createMockAgent(),
  deps: Parameters<typeof makeTreeFixture>[2] = {},
): Promise<TreeFixture> {
  const f = makeTreeFixture(mock, chatId, deps);
  try {
    await f.chat.start();
    await f.chat.prompt("root turn");
  } catch (error) {
    await f.dispose();
    throw error;
  }
  return f;
}

/** Reconnect and authenticate the gated restore with `methodId`. */
export async function reconnectWithAuth(
  f: Pick<TreeFixture, "chat">,
  methodId = "mock-login",
): Promise<void> {
  await f.chat.reconnect();
  await f.chat.authenticate(methodId);
}
