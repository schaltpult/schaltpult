import { createProjectFacts } from "../../src/application/projectFacts.js";
// A08 (06.2-21): shared fixture adapter — constructs the real chat service
// over a MUTABLE ports object. Every port re-reads the object at call time so
// fixtures can swap catalog/cwd/consent after construction (the pre-service
// panel read its deps lazily the same way).

import {
  createChatService,
  type ChatService,
  type HostAggregateDeps,
} from "../../src/application/chatService.js";
import type { ChatRegistry } from "../../src/chat/chatRegistry.js";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import type { WorkingDirResult } from "../../src/util/workingDir.js";
import type { HistoryRecorder } from "../../src/chat/historyStore.js";
import type { Log } from "../../src/util/log.js";

export type ServiceFixturePorts = {
  registry: ChatRegistry;
  catalog(): CatalogEntry[];
  consent: import("../../src/discovery/consent.js").ConsentStore;
  resolveCwd(): Promise<WorkingDirResult>;
  /** Fixtures return loosely-typed host-dep records; cast at the boundary. */
  createHostDeps(agentName: string): HostAggregateDeps;
  history?: HistoryRecorder;
  log: Log;
};

export function fixtureChatService(ports: ServiceFixturePorts): ChatService {
  return createChatService({
    registry: ports.registry,
    catalog: () => ports.catalog(),
    consent: ports.consent,
    resolveCwd: () => ports.resolveCwd(),
    createHostDeps: (agentName: string) => ports.createHostDeps(agentName),
    ...(ports.history !== undefined ? { history: ports.history } : {}),
    log: {
      error: (line) => ports.log.error(line),
      warn: (line) => ports.log.warn(line),
      info: (line) => ports.log.info(line),
      debug: (line) => ports.log.debug(line),
    },
  });
}

export function fixturePanelService(ports: ServiceFixturePorts) {
  const chatService = fixtureChatService(ports);
  return { chatService, facts: createProjectFacts(chatService, ports.registry) };
}
