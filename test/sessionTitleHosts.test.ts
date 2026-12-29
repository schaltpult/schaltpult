// Both hosts' rename path: the visible title never flips back to the old
// name while the agent's stored (possibly normalized) title replaces the
// local one, and a later agent-side session_info_update shows through.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import { client } from "@agentclientprotocol/sdk/unstable";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import type { HistoryRecorder } from "../src/chat/historyStore.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import { createRootsPresentation } from "../src/server/rootsPresentation.js";
import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import { noopLog } from "../src/util/log.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE, type MockAgent } from "./mocks/agent.js";
import { mockSpawnedAgent } from "./support/agentFixtures.js";
import { deferred } from "./support/deferred.js";
import { settle, until } from "./support/ticks.js";
import { withTempDir } from "./support/tempDir.js";
import { testV1Connection } from "./support/testInitialize.js";
import { flushTwice, loadHostPanel, renameConversation, startChatted } from "./support/panelHostHarness.js";

const ENTRY: CatalogEntry = {
  name: "mock",
  agentDefinition: { command: "mock", args: [] },
} as CatalogEntry;

describe("session title sync in the hosts", function () {
  this.timeout(15_000);

  it("web runtime path: visible title never flips back to the old name", async () => {
    let runtime: ProjectRuntime | undefined;
    let mock: MockAgent | undefined;
    let offTitle: (() => void) | undefined;
    let offFacts: (() => void) | undefined;
    await withTempDir("acp-title-web-", async (root) => {
      const stateDir = join(root, "state");
      await mkdir(stateDir);
      const projectDir = await realpath(await mkdtemp(join(root, "project-")));
      const projects = createProjectRuntimes(createProjectCatalog({ stateDir, log: noopLog }));
      try {
        const selected = await projects.select(projectDir);
        assert.equal(selected.ok, true);
        if (!selected.ok) throw new Error("project select failed");
        runtime = projects.get(selected.projectId)!;
        runtime.consent.grant(ENTRY.name, ENTRY.agentDefinition);
        const pending = deferred<{ title: string }>();
        const createHostDeps = (): HostAggregateDeps => ({
          spawnAgent: () => mockSpawnedAgent(),
          createConnection: (_child, hooks) => {
            const agent = createMockAgent({
              initialize: {
                ...DEFAULT_INITIALIZE_RESPONSE,
                agentCapabilities: { sessionCapabilities: { title: {} } },
              },
              setTitle: () => pending.promise,
            });
            mock = agent;
            const app = registerAgentRequestHandlers(
              registerSessionUpdateListener(client({ name: "title-web-test" }), hooks),
              hooks,
            );
            return testV1Connection(app.connect(agent.app));
          },
          initialize: (peer) => peer.initialize(),
          isAuthIntent,
          isAuthRequired,
          log: noopLog,
        });
        const { application } = runtime.activate({
          catalog: () => [ENTRY],
          createHostDeps,
          log: noopLog,
        });
        const started = await application.service.startConversation(ENTRY, { cwdDir: runtime.canonicalDir });
        assert.equal(started.status, "started");
        if (started.status !== "started") throw new Error("start failed");
        const chatId = started.chatId;
        const submitted = await application.service.submitPrompt(chatId, "hello");
        assert.equal(submitted.status, "sent");
        const sessionId = application.registry.get(chatId)!.chat.state().sessionId;
        assert.equal(sessionId, "s1");
        assert.ok(mock !== undefined);
        const agent = mock;

        const presentation = createRootsPresentation({ runtime });
        const seen: string[] = [];
        const record = (): void => {
          // The channel's title listener calls publishRoots; snapshot() is the
          // exact card projection, titleOf() covers a deduped unchanged frame.
          const snapshot = presentation.snapshot();
          const title = snapshot?.cards.find((card) => card.chatId === chatId)?.title
            ?? presentation.titleOf(chatId);
          if (title !== undefined) seen.push(title);
        };
        offTitle = runtime.onTitleChange(() => record());
        offFacts = application.facts.subscribe((event) => {
          if (event.type === "aggregate" && event.seam === "onSessionInfo" && event.chatId === chatId) record();
        });

        agent.emitSessionUpdate(sessionId!, { sessionUpdate: "session_info_update", title: "Old web title" } as never);
        await until(() => presentation.titleOf(chatId) === "Old web title", "old web title");

        const history = runtime.stores().history;
        const storedTitle = (): string | undefined =>
          history.entryFor(ENTRY.name, runtime!.canonicalDir, sessionId!)?.title;

        seen.length = 0;
        application.service.renameChat(chatId, "  Mine  ", runtime.titles());
        assert.equal(presentation.titleOf(chatId), "Mine", "the local title applies at once");
        assert.equal(storedTitle(), "Mine", "the web host now persists the local title to history");
        await until(() => agent.received.setTitle.length === 1, "web set_title request");
        assert.equal(seen.includes("Old web title"), false, "no projection before the answer shows the old name");
        assert.ok(seen.includes("Mine"));

        pending.resolve({ title: "Normalized" });
        await until(() => presentation.titleOf(chatId) === "Normalized", "normalized web title");
        await until(() => storedTitle() === "Normalized", "normalized history title");
        await settle();
        assert.equal(seen.includes("Old web title"), false, "no projection in between falls back to the old name");
        assert.ok(seen.includes("Normalized"));
        assert.equal(runtime.titles().titleOf(chatId), undefined, "the local user title is dropped");
        assert.equal(presentation.titleOf(chatId), "Normalized");

        agent.emitSessionUpdate(sessionId!, { sessionUpdate: "session_info_update", title: "Agent /rename" } as never);
        await until(() => presentation.titleOf(chatId) === "Agent /rename", "agent rename shows");
      } finally {
        offTitle?.();
        offFacts?.();
        if (runtime !== undefined) {
          try { await runtime.shutdown(); } finally { runtime.dispose(); }
        }
      }
    });
  });

  it("VS Code panel path: visible title never flips back to the old name", async () => {
    const pending = deferred<{ title: string }>();
    const titles: string[] = [];
    const recorder: HistoryRecorder = {
      onSessionNew() {},
      onActivity() {},
      onTitle: (_agent, _cwd, _session, title) => { titles.push(title); },
    };
    const h = loadHostPanel(
      () => ({
        initialize: {
          ...DEFAULT_INITIALIZE_RESPONSE,
          agentCapabilities: { sessionCapabilities: { title: {} } },
        },
        setTitle: () => pending.promise,
      }),
      undefined,
      { history: recorder },
    );
    let chatId: string | undefined;
    let unsubscribe = (): void => {};
    try {
      chatId = await startChatted(h);
      const currentChatId = chatId;
      const mock = h.toolsFor(currentChatId).mock;
      await until(
        () => h.registry.get(currentChatId)?.chat.state().sessionId === "s1",
        "panel session established",
      );
      mock.emitSessionUpdate("s1", { sessionUpdate: "session_info_update", title: "Old panel title" } as never);
      await until(
        () => h.panel.overview.snapshot().cards.find((card) => card.chatId === currentChatId)?.title === "Old panel title",
        "old panel title",
      );

      const seen: string[] = [];
      unsubscribe = h.panel.overview.subscribe((snapshot) => {
        const card = snapshot.cards.find((candidate) => candidate.chatId === currentChatId);
        if (card !== undefined) seen.push(card.title);
      });
      h.onPost((message) => {
        if (message.chatId !== currentChatId) return;
        if (message.t === "session-meta") seen.push(String(message.bannerTitle));
        if (message.t === "view" && message.view === "show-chat") seen.push(String(message.bannerTitle));
      });
      seen.length = 0;
      titles.length = 0;

      await renameConversation(h, currentChatId, "  Mine  ");
      assert.equal(
        h.panel.overview.snapshot().cards.find((card) => card.chatId === currentChatId)?.title,
        "Mine",
        "the local title applies at once",
      );
      await until(() => mock.received.setTitle.length === 1, "panel set_title request");
      assert.equal(titles[0], "Mine", "the panel persists the local title to history");
      assert.equal(seen.includes("Old panel title"), false, "no projection before the answer shows the old name");
      assert.ok(seen.includes("Mine"));

      pending.resolve({ title: "Normalized" });
      await until(
        () => h.panel.overview.snapshot().cards.find((card) => card.chatId === currentChatId)?.title === "Normalized",
        "normalized panel title",
      );
      await flushTwice();
      assert.equal(seen.includes("Old panel title"), false, "no projection in between falls back to the old name");
      assert.ok(seen.includes("Normalized"));
      const meta = [...h.posts].reverse().find(
        (message) => message.t === "session-meta" && message.chatId === currentChatId,
      ) as { bannerTitle?: string } | undefined;
      assert.equal(meta?.bannerTitle, "Normalized", "the focused banner carries the stored title");
      assert.equal(titles.at(-1), "Normalized");

      mock.emitSessionUpdate("s1", { sessionUpdate: "session_info_update", title: "Agent /rename" } as never);
      await until(
        () => h.panel.overview.snapshot().cards.find((card) => card.chatId === currentChatId)?.title === "Agent /rename",
        "agent rename shows in the panel",
      );
      const nextMeta = [...h.posts].reverse().find(
        (message) => message.t === "session-meta" && message.chatId === currentChatId,
      ) as { bannerTitle?: string } | undefined;
      assert.equal(nextMeta?.bannerTitle, "Agent /rename");
      assert.equal(seen.includes("Old panel title"), false);
    } finally {
      unsubscribe();
      if (chatId !== undefined) await h.registry.close(chatId);
      h.dispose();
    }
  });
});
