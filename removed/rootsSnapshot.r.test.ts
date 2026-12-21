// Extracted from ./rootsSnapshot.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 47-04 (NAV-02/NAV-03): the per-connection roots presentation — truthful
// cards assembled from runtime facts, per-connection unread/stopping state,
// JSON dedup, and one runtime title store broadcasting to every connection.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import type { ProjectRuntime } from "../src/server/projects.js";
import { createRootsPresentation } from "../src/server/rootsPresentation.js";
import { validateOverviewIntent } from "../src/agentOverview/overviewIntentValidator.js";

type RuntimeHarness = {
  runtimes: ReturnType<typeof createProjectRuntimes>;
  runtime: ProjectRuntime;
  projectId: string;
  dispose(): Promise<void>;
};

async function runtimeHarness(): Promise<RuntimeHarness> {
  const root = await mkdtemp(join(tmpdir(), "acp-roots-title-"));
  const stateDir = join(root, "state");
  await mkdir(stateDir);
  const projectDir = await realpath(await mkdtemp(join(root, "project-")));
  const runtimes = createProjectRuntimes(createProjectCatalog({ stateDir, log: () => {} }));
  const selected = await runtimes.select(projectDir);
  assert.equal(selected.ok, true);
  if (!selected.ok) throw new Error("project selection failed");
  const runtime = runtimes.get(selected.projectId);
  assert.ok(runtime !== undefined);
  return {
    runtimes,
    runtime,
    projectId: selected.projectId,
    async dispose() {
      for (const candidate of runtimes.all()) {
        await candidate.shutdown();
        candidate.dispose();
      }
      await rm(root, { recursive: true, force: true });
    },
  };
}

type FakeRoot = {
  chatId: string;
  agentName?: string;
  cwd?: string;
  lifecycle?: unknown;
  turn?: unknown;
  binding?: unknown;
  sessionId?: string;
  sessionTitle?: string;
  ordinal?: number;
  pending?: readonly unknown[];
  queued?: number;
  health?: unknown;
  creatingSession?: boolean;
  /** Omit the shared aggregate state, as before the first onStateChange. */
  stateUndelivered?: boolean;
};

/** A structural runtime double: only the facts/registry/titles surface the
 * roots presentation is allowed to read. */
function fakeRuntime(roots: readonly FakeRoot[], registryOnly: readonly FakeRoot[] = []) {
  const titles = new Map<string, string>();
  const facts = roots.map((root, index) => ({
    chatId: root.chatId,
    agentName: root.agentName ?? "nobs",
    cwd: root.cwd ?? `/work/${index + 1}`,
    ordinal: root.ordinal ?? index + 1,
    ...(root.stateUndelivered === true
      ? {}
      : {
          state: {
            lifecycle: root.lifecycle ?? { phase: "ready" },
            turn: root.turn ?? { phase: "idle" },
            ...(root.binding !== undefined ? { binding: root.binding } : {}),
            creatingSession: root.creatingSession ?? false,
            turnIdentity: { status: "absent" },
          },
        }),
    ...(root.sessionTitle !== undefined ? { sessionTitle: root.sessionTitle } : {}),
    pendingInteractions: root.pending ?? [],
    ...(root.health !== undefined ? { health: root.health } : {}),
  }));
  const entries = new Map([...roots, ...registryOnly].map((root) => [root.chatId, {
    chatId: root.chatId,
    agentName: root.agentName ?? "nobs",
    cwd: root.cwd ?? "/work",
    chat: {
      state: () => ({
        lifecycle: root.lifecycle ?? { phase: "ready" },
        turn: root.turn ?? { phase: "idle" },
        creatingSession: root.creatingSession ?? false,
        ...(root.sessionId !== undefined ? { sessionId: root.sessionId } : {}),
        binding: root.binding,
      }),
      queuedProjection: () => ({ count: root.queued ?? 0 }),
      pendingInteractions: () => root.pending ?? [],
    },
  }]));
  const runtime = {
    application: () => ({ facts: { all: () => facts }, registry: { get: (chatId: string) => entries.get(chatId) } }),
    titles: () => ({
      titleOf: (chatId: string) => titles.get(chatId),
      setTitle: (chatId: string, title: string | undefined) => {
        if (title === undefined) titles.delete(chatId);
        else titles.set(chatId, title);
      },
    }),
  } as unknown as Pick<ProjectRuntime, "application" | "titles">;
  return { runtime, titles, facts };
}

describe("rootsPresentation (47-04, NAV-02)", () => {

  it("exposes no presentation-time seen/unread mutator", () => {
    const { runtime } = fakeRuntime([{ chatId: "one" }]);
    const presentation = createRootsPresentation({ runtime });
    assert.equal((presentation as unknown as Record<string, unknown>).markSeen, undefined);
    assert.equal((presentation as unknown as Record<string, unknown>).markUnread, undefined);
  });

  it("the existing validator rejects an empty title before any write", async () => {
    const harness = await runtimeHarness();
    try {
      const verdict = validateOverviewIntent(
        { command: "overview/rename", chatId: "chat-1", title: "   " },
        { openChatIds: ["chat-1"] },
      );
      assert.equal(verdict.accepted, false);
      assert.equal(harness.runtime.titles().titleOf("chat-1"), undefined, "zero writes");
    } finally {
      await harness.dispose();
    }
  });
});

const SMOKE_AGENT = join(process.cwd(), "test/support/installedSmokeAgent.ts");
