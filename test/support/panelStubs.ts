// Complete typed stubs for the panel's registry and aggregate-deps seams.
// Methods a fixture never drives are still present, so interface growth breaks
// compilation here instead of surfacing as a runtime undefined.
import type { ChatRegistry } from "../../src/chat/chatRegistry.js";
import type { HostAggregateDeps } from "../../src/application/chatService.js";
import { noopLog } from "../../src/util/log.js";

/** A registry where every method is an inert default; override only what is driven. */
export function registryStub(overrides: Partial<ChatRegistry> = {}): ChatRegistry {
  return {
    register: () => { throw new Error("registryStub: register is not configured"); },
    get: () => undefined,
    focus: () => undefined,
    focused: () => undefined,
    close: async () => {},
    shutdownAll: async () => {},
    all: () => [],
    closedRecently: () => false,
    findBySession: () => undefined,
    reserveBySession: () => Promise.reject(new Error("registryStub: reserveBySession is not configured")),
    onChatsChange: () => () => {},
    ...overrides,
  };
}

/** A host-deps record whose required seams throw if a test actually drives them. */
export function hostDepsStub(overrides: Partial<HostAggregateDeps> = {}): HostAggregateDeps {
  return {
    spawnAgent: () => { throw new Error("hostDepsStub: spawnAgent is not configured"); },
    createConnection: () => { throw new Error("hostDepsStub: createConnection is not configured"); },
    initialize: async () => { throw new Error("hostDepsStub: initialize is not configured"); },
    log: noopLog,
    ...overrides,
  };
}
