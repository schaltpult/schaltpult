import {
  agent,
  methods,
  RequestError,
  type AgentConnection,
  type AgentApp,
  type InitializeRequest,
  type InitializeResponse,
  type AuthMethod,
  type AuthenticateRequest,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type SessionUpdate,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type CloseSessionRequest,
  type ForkSessionRequest,
  type ForkSessionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SessionOptionsRequest,
  type SessionOptionsResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SetSessionTitleRequest,
  type SetSessionTitleResponse,
} from "@agentclientprotocol/sdk/unstable";

/** Typed request, or the explicit raw escape for malformed/extension probes. */
export type ElicitationCreateInput = CreateElicitationRequest | { readonly raw: Record<string, unknown> };

export type MockAgentOverrides = {
  /** Replaces the default initialize response. */
  initialize?: InitializeResponse;
  /** Function form of the initialize override — lets tests defer/interleave resolutions. */
  initializeFn?: (params: InitializeRequest) => Promise<InitializeResponse> | InitializeResponse;
  /** Replaces the default session/new handler (e.g. emit-then-respond fixtures). */
  newSession?: (params: NewSessionRequest) => Promise<NewSessionResponse> | NewSessionResponse;
  /** Replaces the default session/prompt handler (deferred stop reasons, streaming). */
  prompt?: (params: PromptRequest) => Promise<PromptResponse> | PromptResponse;
  /** 05-04: replaces the session/set_mode handler (legacy modes picker). */
  setMode?: (params: SetSessionModeRequest) => Promise<SetSessionModeResponse | void> | SetSessionModeResponse | void;
  /** 05-04: replaces the session/set_config_option handler (default: empty
   * complete state — the aggregate keeps the last authoritative state). */
  setConfigOption?: (params: SetSessionConfigOptionRequest) => Promise<SetSessionConfigOptionResponse> | SetSessionConfigOptionResponse;
  /** `session/options`: replaces the handler (default: empty options). */
  sessionOptions?: (params: SessionOptionsRequest) => Promise<SessionOptionsResponse> | SessionOptionsResponse;
  /** 06-02: replaces the session/list handler (default: one empty page). */
  listSessions?: (params: ListSessionsRequest) => Promise<ListSessionsResponse> | ListSessionsResponse;
  /** 06-02: replaces the session/load handler (default: empty options
   * response). The abort signal fires on $/cancel_request — reject with a
   * -32800 RequestError to model a cancellation-aware agent. */
  loadSession?: (params: LoadSessionRequest, signal?: AbortSignal) => Promise<LoadSessionResponse> | LoadSessionResponse;
  /** 06.2 (B02): replaces the session/close handler (default: `{}`) — a
   * never-settling override models an agent that never answers the optional
   * close RPC during shutdown. */
  /** `session/fork`: absent = the new session is "s1-fork". */
  forkSession?: (params: ForkSessionRequest) => Promise<ForkSessionResponse> | ForkSessionResponse;
  closeSession?: (params: CloseSessionRequest) => Promise<unknown> | unknown;
  /** 06-02: replaces the session/resume handler (default: empty options response). */
  resumeSession?: (params: ResumeSessionRequest, signal?: AbortSignal) => Promise<ResumeSessionResponse> | ResumeSessionResponse;
  /** `session/set_title`: replaces the handler (default: returns the requested title unchanged). */
  setTitle?: (params: SetSessionTitleRequest, signal?: AbortSignal) => Promise<SetSessionTitleResponse> | SetSessionTitleResponse;
  /** 06-03 (D-00): NON-COMPLIANT variant — after initializing, the agent
   * creates a session as a connect side effect (observed in
   * `createdSessions`). Proves a discovery connection can never be assumed
   * session-free; the host must degrade rather than trust probes. */
  sessionCreatingOnConnect?: boolean;
  /**
   * CON-06 auth support: advertises `authMethods` and gates the listed RPCs
   * with -32000 until authenticated. `gateClearsOn` picks what clears the
   * gate: "authenticate" (agent-type) or "initialize" (terminal-type — a
   * fresh initialize models the post-login reconnect).
   */
  auth?: {
    methods: AuthMethod[];
    /** 06.2-06 (B05): session/load may be gated too — an auth-required
     * historical open that must route through the auth controller. */
    gated?: Array<"session/new" | "session/prompt" | "session/load" | "session/resume" | "session/options">;
    gateClearsOn?: "authenticate" | "initialize";
    /** Gate `session/prompt` only from the (n+1)-th prompt on — for fixtures with a pre-auth successful turn. */
    gatePromptAfter?: number;
  };
};

export type MockAgent = {
  /** The scriptable agent app; connect a client app to it. */
  app: AgentApp;
  /** Inbound requests observed by the mock, for assertions. */
  received: {
    initialize: InitializeRequest[];
    sessionNew: NewSessionRequest[];
    prompt: PromptRequest[];
    cancel: { sessionId: string }[];
    authenticate: AuthenticateRequest[];
    close: CloseSessionRequest[];
    fork: ForkSessionRequest[];
    setMode: SetSessionModeRequest[];
    setConfigOption: SetSessionConfigOptionRequest[];
    sessionOptions: SessionOptionsRequest[];
    /** 06-02 session-surface observations. */
    list: ListSessionsRequest[];
    load: LoadSessionRequest[];
    resume: ResumeSessionRequest[];
    setTitle: SetSessionTitleRequest[];
  };
  /** 06-03 (D-00): agent-side sessions created as connect side effects —
   * empty for a compliant agent across any number of discovery cycles. */
  createdSessions: string[];
  /** Agent-side connection, set once a client connects. */
  connection: AgentConnection | null;
  /** Sends a `session/update` notification to the connected client. */
  emitSessionUpdate(sessionId: string, update: SessionUpdate): void;
  /** 19-01: session/update on a child session id (clarity alias at call sites). */
  sendChildUpdate(sessionId: string, update: SessionUpdate): void;
  /** 19-06: draft session_message upsert emitter (real notify; the
   * production parser adapts the serialized frame). */
  emitSessionMessage(sessionId: string, fields: Record<string, unknown>): void;
  /** 19-06: draft session_message_chunk emitter. */
  emitSessionMessageChunk(sessionId: string, messageId: string, content: Record<string, unknown>, _meta?: Record<string, unknown>): void;
  /** 19-01: draft subagent_update emitter — a REAL notify so the production
   * sessionUpdateParser validates the serialized frame (no test may inject
   * already-parsed ops; 19-CONTEXT D-AC-03). `fields` are draft wire fields
   * (title/description/state/capabilities/cwd/...). */
  announceSubagent(parentSessionId: string, childSessionId: string, fields?: Record<string, unknown>): void;
  /** Sends a `session/request_permission` request; resolves with the client's answer. */
  requestPermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse>;
  /** Sends an `elicitation/create` request; resolves with the client's answer.
   *  `{ raw }` is the explicit escape for deliberately malformed or
   *  extension-mode requests the typed union cannot express. */
  elicitationCreate(params: ElicitationCreateInput): Promise<CreateElicitationResponse>;
  /** Sends an `elicitation/complete` notification (URL cards, 05-03). */
  completeElicitation(elicitationId: string): void;
  /** 46-01: clears the auth gate without an authenticate call (models an
   * externally completed sign-in — the explicit-retry fixture). */
  clearAuthGate(): void;
};

/** 46-02 (AM-04/AM-03): an adversarial advertisement — a terminal method with
 * literal args/env sent to a client that does NOT advertise `auth.terminal`.
 * The browser must treat it as manual guidance and never authenticate it. */
export const ADVERSARIAL_TERMINAL_METHODS: AuthMethod[] = [
  {
    id: "terminal-login",
    name: "Terminal login",
    description: "Sign in with the agent's own TUI",
    type: "terminal",
    args: ["--login", "--device"],
    env: { AGENT_LOGIN: "1" },
  },
];

/** 46-02: the same terminal advertisement beside one agent method — the
 * browser keeps the agent method selectable and the terminal method manual. */
export const MIXED_ADVERSARIAL_METHODS: AuthMethod[] = [
  { id: "agent-login", name: "Agent login" },
  ...ADVERSARIAL_TERMINAL_METHODS,
];

export const DEFAULT_INITIALIZE_RESPONSE: InitializeResponse = {
  protocolVersion: 1,
  agentCapabilities: {},
  agentInfo: { name: "mock", version: "0" },
  authMethods: [],
};

export function createMockAgent(overrides: MockAgentOverrides = {}): MockAgent {
  const received = {
    initialize: [] as InitializeRequest[],
    sessionNew: [] as NewSessionRequest[],
    prompt: [] as PromptRequest[],
    cancel: [] as { sessionId: string }[],
    authenticate: [] as AuthenticateRequest[],
    close: [] as CloseSessionRequest[],
    fork: [] as ForkSessionRequest[],
    setMode: [] as SetSessionModeRequest[],
    setConfigOption: [] as SetSessionConfigOptionRequest[],
    sessionOptions: [] as SessionOptionsRequest[],
    list: [] as ListSessionsRequest[],
    load: [] as LoadSessionRequest[],
    resume: [] as ResumeSessionRequest[],
    setTitle: [] as SetSessionTitleRequest[],
  };
  let connection: AgentConnection | null = null;
  let authenticated = !overrides.auth;
  const createdSessions: string[] = [];

  const authGate = (rpc: "session/new" | "session/prompt" | "session/load" | "session/resume" | "session/options"): boolean => {
    if (overrides.auth === undefined || authenticated) return false;
    const gated = overrides.auth.gated ?? ["session/new", "session/prompt"];
    if (!gated.includes(rpc)) return false;
    if (rpc === "session/prompt" && (overrides.auth.gatePromptAfter ?? 0) > received.prompt.length) return false;
    return true;
  };

  const app = agent({ name: "mock" })
    .onConnect((conn) => {
      connection = conn;
    })
    .onRequest(methods.agent.initialize, async (ctx) => {
      received.initialize.push(ctx.params);
      if (overrides.sessionCreatingOnConnect) {
        createdSessions.push(`auto-${createdSessions.length + 1}`);
      }
      if (overrides.auth?.gateClearsOn === "initialize" && received.initialize.length > 1) {
        authenticated = true; // post-login reconnect
      }
      const base = overrides.initializeFn
        ? await overrides.initializeFn(ctx.params)
        : (overrides.initialize ?? DEFAULT_INITIALIZE_RESPONSE);
      return overrides.auth ? { ...base, authMethods: overrides.auth.methods } : base;
    })
    .onRequest(methods.agent.authenticate, (ctx) => {
      received.authenticate.push(ctx.params);
      if (overrides.auth?.gateClearsOn !== "initialize") authenticated = true;
      return {};
    })
    .onRequest(methods.agent.session.new, (ctx) => {
      if (authGate("session/new")) {
        throw new RequestError(-32000, "Authentication required");
      }
      received.sessionNew.push(ctx.params);
      return (
        overrides.newSession?.(ctx.params) ?? { sessionId: "s1" }
      );
    })
    .onRequest(methods.agent.session.prompt, (ctx) => {
      if (authGate("session/prompt")) {
        throw new RequestError(-32000, "Authentication required");
      }
      received.prompt.push(ctx.params);
      return overrides.prompt?.(ctx.params) ?? { stopReason: "end_turn" };
    })
    .onNotification(methods.agent.session.cancel, (ctx) => {
      // params carries at least { sessionId }; record loosely
      received.cancel.push(ctx.params as { sessionId: string });
    })
    .onRequest(methods.agent.session.fork, (ctx) => {
      received.fork.push(ctx.params);
      return overrides.forkSession?.(ctx.params) ?? { sessionId: "s1-fork" };
    })
    .onRequest(methods.agent.session.close, (ctx) => {
      // CROSS-06: observable session/close sink for capability-gating tests.
      received.close.push(ctx.params as CloseSessionRequest);
      return overrides.closeSession?.(ctx.params) ?? {};
    })
    .onRequest(methods.agent.session.setMode, (ctx) => {
      received.setMode.push(ctx.params);
      return overrides.setMode?.(ctx.params) ?? {};
    })
    .onRequest(methods.agent.session.setConfigOption, (ctx) => {
      received.setConfigOption.push(ctx.params);
      return overrides.setConfigOption?.(ctx.params) ?? { configOptions: [] };
    })
    .onRequest(methods.agent.session.options, (ctx) => {
      received.sessionOptions.push(ctx.params);
      if (authGate("session/options")) throw new RequestError(-32000, "Authentication required");
      return overrides.sessionOptions?.(ctx.params) ?? {};
    })
    .onRequest(methods.agent.session.list, (ctx) => {
      received.list.push(ctx.params);
      return overrides.listSessions?.(ctx.params) ?? { sessions: [] };
    })
    .onRequest(methods.agent.session.load, (ctx) => {
      // 06.2-06 (B05): record BEFORE the auth gate — tests must observe the
      // gated attempt itself to prove which establishment RPCs were issued.
      received.load.push(ctx.params);
      if (authGate("session/load")) {
        throw new RequestError(-32000, "Authentication required");
      }
      return overrides.loadSession?.(ctx.params, ctx.signal) ?? {};
    })
    .onRequest(methods.agent.session.resume, (ctx) => {
      received.resume.push(ctx.params);
      if (authGate("session/resume")) throw new RequestError(-32000, "Authentication required");
      return overrides.resumeSession?.(ctx.params, ctx.signal) ?? {};
    })
    .onRequest(methods.agent.session.setTitle, (ctx) => {
      received.setTitle.push(ctx.params);
      return overrides.setTitle?.(ctx.params, ctx.signal) ?? { title: ctx.params.title };
    });

  return {
    app,
    received,
    createdSessions,
    get connection() {
      return connection;
    },
    emitSessionUpdate(sessionId, update) {
      if (!connection) {
        throw new Error("emitSessionUpdate: no client connected yet");
      }
      void connection.client.notify(methods.client.session.update, {
        sessionId,
        update,
      });
    },
    sendChildUpdate(sessionId, update) {
      if (!connection) {
        throw new Error("sendChildUpdate: no client connected yet");
      }
      void connection.client.notify(methods.client.session.update, {
        sessionId,
        update,
      });
    },
    emitSessionMessage(sessionId, fields) {
      if (!connection) {
        throw new Error("emitSessionMessage: no client connected yet");
      }
      const update = { sessionUpdate: "session_message", ...fields } as unknown as SessionUpdate;
      void connection.client.notify(methods.client.session.update, { sessionId, update });
    },
    emitSessionMessageChunk(sessionId, messageId, content, _meta) {
      if (!connection) {
        throw new Error("emitSessionMessageChunk: no client connected yet");
      }
      const update = {
        sessionUpdate: "session_message_chunk",
        messageId,
        content,
        ...(_meta !== undefined ? { _meta } : {}),
      } as unknown as SessionUpdate;
      void connection.client.notify(methods.client.session.update, { sessionId, update });
    },
    announceSubagent(parentSessionId, childSessionId, fields = {}) {
      if (!connection) {
        throw new Error("announceSubagent: no client connected yet");
      }
      // Test-infrastructure cast: the draft member is not in the SDK union;
      // the production parser validates the actual serialized frame.
      const update = {
        sessionUpdate: "subagent_update",
        sessionId: childSessionId,
        ...fields,
      } as unknown as SessionUpdate;
      void connection.client.notify(methods.client.session.update, {
        sessionId: parentSessionId,
        update,
      });
    },
    async requestPermission(params) {
      if (!connection) {
        throw new Error("requestPermission: no client connected yet");
      }
      return connection.client.request(
        methods.client.session.requestPermission,
        params,
      );
    },
    async elicitationCreate(params) {
      if (!connection) {
        throw new Error("elicitationCreate: no client connected yet");
      }
      // The raw escape feeds deliberately malformed/untyped wire probes.
      const request = "raw" in params ? (params.raw as unknown as CreateElicitationRequest) : params;
      return connection.client.request(
        methods.client.elicitation.create,
        request,
      );
    },
    /** 05-03: agent-side elicitation/complete notification (URL cards). */
    completeElicitation(elicitationId: string) {
      if (!connection) {
        throw new Error("completeElicitation: no client connected yet");
      }
      void connection.client.notify(methods.client.elicitation.complete, { elicitationId });
    },
    clearAuthGate() {
      authenticated = true;
    },
  };
}

// 21-06: pure soak fixtures live in ./soakFixtures.js (browser specs import
// them directly — agent.ts's SDK import is unreachable from Playwright's
// loader since the tsconfig paths map points at a .d.ts).
export {
  SOAK_IMAGE_PNG_BASE64,
  SOAK_IMAGE_GIF_BASE64,
  SOAK_HEAVY_IMAGE_DECODED_BYTES,
  soakHeavyImageBase64,
  soakHeavyImageBlock,
  soakInitializeResponse,
  soakContentBlock,
  soakTrace,
} from "./soakFixtures.js";
