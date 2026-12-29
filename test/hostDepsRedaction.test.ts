// Messages refactor 3B: both hosts hand the chat aggregate a per-connection
// redactor built from the definition the chat launched. Real host deps (the
// standalone server's createStandalonePorts and the compiled VS Code extension's
// createHostDeps), a real child started with the secrets in its argv/env, a real
// aggregate: a launched value never reaches a stderr row, a crash row or the
// prompt-failure notice in either host.
import { noopLog } from "../src/util/log.js";
import assert from "node:assert/strict";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { agentRowsUnder, type AgentRows } from "./support/agentRowsFixture.js";
import { createVscodeApi, loadCompiledExtension } from "./support/vscodeStub.js";

const ARG_SECRET = "--token=ARG-SECRET-VALUE";
const ENV_SECRET = "ENV-SECRET-VALUE";
const LEAK = `connecting with ${ARG_SECRET} and key ${ENV_SECRET} done`;

/** A child that stays alive until the fixture kills it; the secrets are in its argv and env. */
const DEFINITION: AgentDefinition = {
  command: process.execPath,
  args: ["-e", "setInterval(() => {}, 1e6)", "--", ARG_SECRET],
  env: { API_KEY: ENV_SECRET },
};

function assertNoSecret(rows: AgentRows): void {
  assert.equal(rows.stderr.length, 1);
  assert.equal(rows.crash.length, 1);
  assert.equal(rows.notices.length, 1);
  for (const text of [...rows.stderr, ...rows.crash, ...rows.notices, rows.redacted]) {
    assert.ok(!text.includes("ARG-SECRET") && !text.includes("ENV-SECRET"), `a launched value leaked into: ${text}`);
    assert.ok(text.includes("[redacted]"), `the redaction is visible in: ${text}`);
  }
}

describe("host deps redact agent rows (3B)", () => {
  it("standalone server: createHostDeps", async () => {
    const ports = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" });
    const hostDeps: HostAggregateDeps = ports.createHostDeps("agent", "project", "chat");
    assertNoSecret(await agentRowsUnder({ agentDefinition: DEFINITION, hostDeps, leak: LEAK }));
  });

  it("VS Code extension: createHostDeps", async () => {
    const ext = loadExtension();
    try {
      const factory = ext.__chatHostDepsForTest?.();
      assert.ok(factory, "activate() exposes the host deps seam");
      assertNoSecret(await agentRowsUnder({ agentDefinition: DEFINITION, hostDeps: factory("agent"), leak: LEAK }));
    } finally {
      await ext.deactivate();
    }
  });
});

// --- the compiled extension under the shared vscode stub --------------------

type ExtensionModule = {
  activate(context: unknown): void;
  deactivate(): Thenable<void>;
  __chatHostDepsForTest?(): ((agentName: string) => HostAggregateDeps) | undefined;
};

function loadExtension(): ExtensionModule {
  const api = createVscodeApi({
    workspace: { isTrusted: true, workspaceFolders: undefined },
  });
  return loadCompiledExtension<ExtensionModule>({
    api,
    context: {
      subscriptions: [] as unknown[],
      extension: { packageJSON: { version: "0.0.0-test" } },
      workspaceState: { get: () => undefined, update: async () => undefined },
    },
  });
}
