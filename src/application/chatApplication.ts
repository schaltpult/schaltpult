import { createChatService, type ChatServiceDeps } from "./chatService.js";
import { createProjectFacts } from "./projectFacts.js";
import type { ChatRegistry } from "../chat/chatRegistry.js";

export type ChatApplicationPorts = Omit<ChatServiceDeps, "registry"> & {
  registry: ChatRegistry;
};

export function createChatApplication(ports: ChatApplicationPorts) {
  const service = createChatService(ports);
  const facts = createProjectFacts(service, ports.registry);
  const { attach: _attach, ...applicationService } = service;
  return { registry: ports.registry, service: applicationService, facts, dispose: () => facts.dispose() };
}

export type ChatApplication = ReturnType<typeof createChatApplication>;
