// Shared in-process standalone-channel fixture for the suites that drive the
// real view channel over an in-memory SDK pair (no child processes). Owns one
// temp root for state and project directories, removes it on dispose(), and
// tears down a setup that throws after listen before rethrowing (AGENTS.md:
// no summary-then-hang, no leaked fixtures).

import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntimeAuthorization } from "../../src/server/auth.js";
import { createViewChannel } from "../../src/server/channel.js";
import type { ViewChannelDeps } from "../../src/server/channelDeps.js";
import { createProjectCatalog } from "../../src/server/projectCatalog.js";
import { createProjectEvents } from "../../src/server/projectEvents.js";
import { createProjectMessageCenters } from "../../src/server/messageCenters.js";
import { createProjectRuntimes, type ProjectRuntimes } from "../../src/server/projects.js";
import type { ActivationPorts, ProjectRuntime } from "../../src/server/projectTypes.js";
import {
  createStandalonePorts,
  type StandalonePorts,
} from "../../src/server/standalonePorts.js";
import type { HostAggregateDeps } from "../../src/application/chatService.js";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import type { ProjectFilesIo } from "../../src/files/projectFiles.js";
import type { CapturedBodyStore } from "../../src/host/capturedBodyStore.js";
import type { ClientProfile } from "../../src/connection/connection.js";
import type { StandaloneAuthFlow } from "../../src/server/standaloneAuth.js";
import type { ProjectConsentStore } from "../../src/server/consentStore.js";
import type { Log } from "../../src/util/log.js";
import { noopLog } from "../../src/util/log.js";
import { createMemoryDismissalStore } from "./memoryDismissals.js";
import { disposable } from "./dispose.js";
import { projectDirIn } from "./tempDir.js";

export type InProcessChannelOptions = {
  runtimeId: string;
  /** Catalog entries served by the ports and the channel. */
  entries: CatalogEntry[];
  /** Per-agent aggregate deps; the fixture supplies the channel wiring. */
  createHostDeps(context: {
    agentName: string;
    chatId: string;
    browserClientProfile: ClientProfile;
  }): HostAggregateDeps;
  clientVersion?: string;
  support?: Parameters<typeof createStandalonePorts>[0]["support"];
  /** ProjectRuntimes catalog (defaults to `entries`). */
  projectCatalogFor?: (projectId: string) => CatalogEntry[];
  /** ProjectRuntimes auth flow factory (default: none). */
  projectAuthFor?: (projectId: string) => StandaloneAuthFlow;
  /** ProjectRuntimes consent override (defaults to its in-memory store). */
  projectConsent?: (projectId: string) => ProjectConsentStore;
  /** The channel catalog (defaults to `entries`). */
  channelCatalogFor?: (projectId: string | undefined) => CatalogEntry[];
  /** Project message centers (default: created fresh; false omits them). */
  messages?: boolean;
  filesIo?: ProjectFilesIo;
  capturedBodyStore?: CapturedBodyStore;
  cloneTicketTtlMs?: number;
  log?: Log;
};

export type InProcessChannel = {
  root: string;
  stateDir: string;
  origin: string;
  cookie: string;
  projects: ProjectRuntimes;
  ports: ActivationPorts;
  standalonePorts: StandalonePorts;
  server: Server;
  /** A fresh canonical project directory inside this fixture's root. */
  projectDir(prefix?: string): Promise<string>;
  /** Select a fresh project directory inside the root. */
  selectProject(prefix?: string): Promise<ProjectRuntime>;
  dispose(): Promise<void>;
};

/** Start the real view channel on loopback with an owned temp root. */
export async function startInProcessChannel(options: InProcessChannelOptions): Promise<InProcessChannel> {
  const log = options.log ?? noopLog;
  const clientVersion = options.clientVersion ?? "0.0.0-test";
  const root = await mkdtemp(join(tmpdir(), `acp-${options.runtimeId}-`));
  const stateDir = join(root, "state");
  let channel: ReturnType<typeof createViewChannel> | undefined;
  let server: Server | undefined;
  try {
    await mkdir(stateDir, { recursive: true });
    const auth = createRuntimeAuthorization();
    const cookie = `schaltpult_session=${auth.redeem(auth.bootstrapToken)!}`;
    const projectEvents = createProjectEvents();
    const messages = options.messages === false
      ? undefined
      : createProjectMessageCenters({ projectEvents, dismissals: createMemoryDismissalStore() });
    const projects = createProjectRuntimes(createProjectCatalog({ stateDir, log }), {
      catalogFor: options.projectCatalogFor ?? (() => options.entries),
      ...(options.projectAuthFor === undefined ? {} : { authFor: options.projectAuthFor }),
      ...(options.projectConsent === undefined ? {} : { consent: options.projectConsent }),
      ...(messages === undefined ? {} : { messages }),
    });
    const basePorts = createStandalonePorts({
      log,
      clientVersion,
      ...(options.support === undefined ? {} : { support: options.support }),
    });
    const browserClientProfile = basePorts.browserClientProfile();
    const createHostDeps = (agentName = "", chatId = ""): HostAggregateDeps =>
      options.createHostDeps({ agentName, chatId, browserClientProfile });
    const ports: ActivationPorts = {
      catalog: () => options.entries,
      createHostDeps: (agentName, chatId) => createHostDeps(agentName, chatId),
      log,
    };
    const standalonePorts: StandalonePorts = {
      ...basePorts,
      createHostDeps: (agentName, _projectId, chatId) => createHostDeps(agentName, chatId ?? ""),
    };
    const serverInstance = createServer() as Server;
    server = serverInstance;
    const channelInstance = createViewChannel(serverInstance, auth, {
      projects,
      ports: standalonePorts,
      runtimeId: options.runtimeId,
      catalogFor: options.channelCatalogFor ?? (() => options.entries),
      saveAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
      removeAgentDefinition: async () => ({ ok: false, reason: "invalid", scope: "global", entryRevision: null, revision: null, current: null }),
      snapshotFor: async () => [],
      projectEvents,
      ...(messages === undefined ? {} : { messages }),
      ...(options.filesIo === undefined ? {} : { filesIo: options.filesIo }),
      ...(options.capturedBodyStore === undefined ? {} : { capturedBodyStore: options.capturedBodyStore }),
      ...(options.cloneTicketTtlMs === undefined ? {} : { cloneTicketTtlMs: options.cloneTicketTtlMs }),
      log,
    } as ViewChannelDeps);
    channel = channelInstance;
    await new Promise<void>((resolve, reject) => {
      serverInstance.once("error", reject);
      serverInstance.listen(0, "127.0.0.1", () => { serverInstance.off("error", reject); resolve(); });
    });
    const address = serverInstance.address();
    if (!address || typeof address === "string") throw new Error("in-process channel did not bind a port");
    const origin = `http://127.0.0.1:${address.port}`;
    const projectDir = (prefix = "project-"): Promise<string> => projectDirIn(root, prefix);
    const selectProject = async (prefix?: string): Promise<ProjectRuntime> => {
      const selection = await projects.select(await projectDir(prefix));
      if (!selection.ok) throw new Error(`selection failed: ${selection.reason}`);
      const runtime = projects.get(selection.projectId);
      if (runtime === undefined) throw new Error("selected project runtime missing");
      return runtime;
    };
    const dispose = disposable(async (): Promise<void> => {
      try {
        channelInstance.dispose();
        serverInstance.closeAllConnections();
        await new Promise<void>((resolve) => serverInstance.close(() => resolve()));
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
    return {
      root,
      stateDir,
      origin,
      cookie,
      projects,
      ports,
      standalonePorts,
      server: serverInstance,
      projectDir,
      selectProject,
      dispose,
    };
  } catch (error) {
    channel?.dispose();
    if (server !== undefined) {
      server.closeAllConnections();
      if (server.listening) await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
