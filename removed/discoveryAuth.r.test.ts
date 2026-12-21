// Extracted from ./discoveryAuth.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-08 (B09/A03, D-03/D-04): connection-local discovery authentication.
// Task 1 (tracer): tree auth-required picks the advertised method in a NATIVE
// Quick Pick (approved 06.2-UI-SPEC copy), agent-type auth retries
// session/list on the SAME parked connection, and no synthetic chat identity
// is ever routed through the chat auth controller.
// Task 2: terminal choice/cancellation/stale-completion matrix.

import assert from "node:assert/strict";
import {
  createDiscoveryAuthController,
  type DiscoveryAuthPickItem,
  type DiscoveryTerminalLaunch,
} from "../src/host/discoveryAuthController.js";
import type { DiscoveryTarget } from "../src/discovery/discoveryIdentity.js";

describe("06.2-08 Task 2: controller unit matrix (argv/env precedence, scoped cancellation)", () => {
  const target = (cwd: string): DiscoveryTarget => ({
    agentName: "mock", cwd, generation: 3, launchIdentity: "cmd:discovery-agent:[]",
  });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  function unitFixture(opts: {
    owned?: boolean;
    shellEnv?: NodeJS.ProcessEnv;
    pickAnswer?: (
      items: Array<DiscoveryAuthPickItem>,
    ) => Promise<DiscoveryAuthPickItem | undefined>;
  } = {}) {
    const launches: DiscoveryTerminalLaunch[] = [];
    const picks: Array<{ title: string; items: unknown[] }> = [];
    const logs: string[] = [];
    let owned = opts.owned ?? true;
    const authCalls: Array<{ cwd: string; methodId: string }> = [];
    const restarts: string[] = [];
    const terminals: Array<{ exitStatus: { code: number } | undefined; disposed: boolean; dispose(): void }> = [];
    const closeListeners: Array<(t: { exitStatus: { code: number } | undefined }) => void> = [];
    const controller = createDiscoveryAuthController(
      {
        log: (line) => logs.push(line),
        showQuickPick: async (items, options) => {
          picks.push({ title: options.title, items: [...items] });
          return opts.pickAnswer !== undefined ? opts.pickAnswer(items) : undefined;
        },
        createTerminal: (launch) => {
          launches.push(launch);
          const t = {
            exitStatus: undefined as { code: number } | undefined,
            disposed: false,
            dispose() {
              this.disposed = true;
            },
          };
          terminals.push(t);
          return t;
        },
        onDidCloseTerminal: (cb) => {
          closeListeners.push(cb as (t: { exitStatus: { code: number } | undefined }) => void);
        },
        captureShellEnv: () => opts.shellEnv ?? {},
      },
      {
        agentLabel: () => "Mock Agent",
        advertisedMethods: () => [{
          id: "t1", name: "Browser sign-in", type: "terminal",
          args: ["login"], env: { C: "method", E: "method" },
        }],
        ownsTarget: () => owned,
        agentDefinitionFor: () => ({
          command: "discovery-agent",
          displayName: "Discovery",
          args: ["--recipe"],
          env: { B: "recipe", C: "recipe", D: "recipe" },
        }),
        authenticateAndRetry: async (t, methodId) => {
          authCalls.push({ cwd: t.cwd, methodId });
        },
        restartTarget: (t) => restarts.push(t.cwd),
      },
    );
    return {
      controller, picks, logs, launches, authCalls, restarts, terminals,
      setOwned: (v: boolean) => {
        owned = v;
      },
      fireClose: (exitCode: number) => {
        const t = terminals[terminals.length - 1];
        if (t === undefined) return;
        t.exitStatus = { code: exitCode };
        for (const fn of [...closeListeners]) fn(t);
      },
    };
  }

  it("lost target ownership after the picker rejects the pick without any action", async () => {
    const f = unitFixture({
      pickAnswer: async (items) => {
        f.setOwned(false); // folder/agent definition changed while the picker was open
        return items[0];
      },
    });
    f.controller.begin(target("/ws"));
    await settle();
    assert.equal(f.launches.length, 0, "a stale pick never relaunches");
    assert.deepEqual(f.authCalls, []);
    assert.deepEqual(f.restarts, []);
  });
});
