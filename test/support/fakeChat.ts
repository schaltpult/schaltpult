// Partial ChatAggregate fakes. Production code calls every ChatAggregate
// method directly (no `?.`), so a fake that implements only part of the type
// must still answer every member it leaves out. `completeChat` fills each
// omitted member from one typed defaults map; the exhaustiveness assertion
// makes a new ChatAggregate method a compile error here instead of a runtime
// `undefined` far from the cause. The object is completed in place, so
// closures and counters the test keeps on it stay the same object.

import type { ChatAggregate, ChatViewState } from "../../src/chat/chatTypes.js";

type Methods = {
  [K in keyof ChatAggregate as ChatAggregate[K] extends (...args: never[]) => unknown ? K : never]: ChatAggregate[K];
};

/** Every ChatAggregate member not supplied by the fake answers with a
 *  type-correct default. */
const DEFAULTS = {
  start: async () => {},
  loadExisting: async () => {},
  resumeExisting: async () => {},
  cancelLoad: () => {},
  prompt: async () => {},
  cancelTurn: async () => false,
  turnIdentity: () => ({ status: "absent" as const }),
  cancelItem: async () => ({ ok: false as const, reason: "fake chat has no item" }),
  forkSession: async () => ({ ok: false as const, reason: "fake chat cannot fork" }),
  rewindSession: async () => ({ ok: false as const, reason: "fake chat cannot rewind" }),
  forkOffered: () => undefined,
  authenticate: async () => {},
  account: () => undefined,
  requestSignIn: () => {},
  signOut: async () => ({ ok: false as const, reason: "fake chat cannot sign out" }),
  close: async () => {},
  dispose: async () => {},
  snapshot: () => ({ rev: 0, items: [] }),
  appendNotice: () => {},
  reportPromptFailure: function (this: Record<string, unknown>, _error: unknown, localDetail: string): void {
    const appendNotice = this.appendNotice;
    if (typeof appendNotice === "function") appendNotice(`prompt failed: ${localDetail}`);
  },
  redactText: (text: string): string => text,
  latestUsage: () => undefined,
  promptCapabilities: () => null,
  sessionTitle: () => undefined,
  setSessionTitle: () => {},
  availableCommands: () => undefined,
  sessionOptions: () => undefined,
  authMethods: () => [],
  pendingInteractions: () => [],
  answeredPermissions: () => [],
  answeredElicitations: () => [],
  completeElicitation: () => false,
  resolveInteraction: () => false,
  cancelInteraction: () => false,
  setAutoApprove: () => {},
  autoApprove: () => false,
  setOption: async () => ({ ok: true as const }),
  agentDefinition: () => ({ command: "mock" }),
  connectionIdentity: () => undefined,
  turnHealth: () => ({ state: "healthy" as const }),
  healthDismissed: () => false,
  dismissHealth: () => "no-stall" as const,
  applyAuthEvent: () => {},
  reconnect: async () => {},
  state: (): ChatViewState => chatViewState(),
  firstPromptPending: () => true,
  enqueuePrompt: () => ({ count: 0, items: [] }),
  enqueueNextPrompt: () => ({ count: 0, items: [] }),
  removeQueued: () => false,
  clearQueued: () => {},
  schedulePrompt: () => ({ count: 0, items: [] }),
  updateScheduled: () => false,
  sendWaiting: () => false,
  continueAfterLimit: () => false,
  dismissLimit: () => false,
  setAutoContinue: () => {},
  restoreUnsent: () => {},
  unsentRows: () => undefined,
  resumeQueue: () => false,
  queuedPromptText: () => ({ found: false as const }),
  queuedProjection: () => ({ count: 0, items: [] }),
  busyForSend: () => false,
  requestInFlight: () => false,
  sendNowOffered: () => false,
  sendNowDefault: () => false,
  protocolVersion: () => undefined,
  retryEstablishment: async () => {},
  retainedEstablishment: () => false,
  childNodes: () => [],
  treeDiagnostics: () => ({}),
  cancelChildWork: () => ({ kind: "refused" as const, reason: "restore-pending" as const }),
  subagentTree: () => ({ rootChatId: "", groups: [] }),
} satisfies { [K in keyof Methods]?: Methods[K] };

/** A complete ChatViewState; tests override only the fields they read. */
export function chatViewState(overrides: Partial<ChatViewState> = {}): ChatViewState {
  return {
    lifecycle: { phase: "ready" },
    turn: { phase: "idle" },
    binding: { state: "provisional", intent: { kind: "first-send" } },
    background: [],
    sendNowOffered: false,
    sendNowDefault: false,
    turnIdentity: { status: "absent" },
    ...overrides,
  };
}

type Missing = Exclude<keyof Methods, keyof typeof DEFAULTS>;
const _exhaustive: Missing extends never ? true : never = true;
void _exhaustive;

/** Typed partial fake: the overrides must match the ChatAggregate member types. */
export function fakeChat<T extends Partial<Methods>>(overrides: T): T & ChatAggregate {
  return completeChat(overrides);
}

/** For fakes whose members carry fake-specific shapes (state with a bare
 *  phase string, call counters…) that the exact ChatAggregate types reject. */
export function completeChat<T extends Partial<ChatAggregate>>(parts: T): T & ChatAggregate {
  const target = parts as Record<string, unknown>;
  for (const name of Object.keys(DEFAULTS) as Array<keyof Methods>) {
    if (!(name in target)) target[name] = DEFAULTS[name];
  }
  return parts as T & ChatAggregate;
}
