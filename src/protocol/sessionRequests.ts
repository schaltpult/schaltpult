// Protocol-neutral session request builders shared by the v1 and v2 peers.
// Each builder takes the version's method-name table plus the few explicit
// per-version shape differences (`mcpServers`, `optionTypeTag`,
// `authMethodNames`), so a protocol addition changes one place and the peers
// keep only their version-specific extras. Pure: no SDK/Node/vscode imports.

import type {
  ForkSessionParams,
  InitialConfigOption,
  NewSessionParams,
  NewSessionResult,
  SessionOptionsParams,
  SessionOptionsResult,
  SetConfigOptionParams,
} from "./peer.js";

/** The subset of the agent request context both SDK versions satisfy. */
export type AgentRequester = {
  request<Response = unknown, Params = unknown>(
    method: string,
    params?: Params,
    options?: { cancellationSignal?: AbortSignal },
  ): Promise<Response>;
  notify<Params = unknown>(method: string, params?: Params): Promise<void>;
};

/** The method names every shared session request uses (identical in v1/v2). */
export type SessionRequestMethods = {
  readonly session: {
    readonly new: string;
    readonly options: string;
    readonly list: string;
    readonly close: string;
    readonly fork: string;
    readonly setTitle: string;
    readonly setConfigOption: string;
    readonly cancel: string;
    readonly delete: string;
  };
  readonly auth: { readonly status: string };
  readonly quota: { readonly status: string };
};

export type AuthMethodNames = { readonly login: string; readonly logout: string };

export type NewSessionRequestOptions = {
  /** v1 carries `mcpServers: []`; v2 omits the field entirely. */
  mcpServers: boolean;
  /** v2 tags a non-boolean option value as `type: "id"`; v1 omits the tag. */
  optionTypeTag: boolean;
};

export type ForkSessionRequestOptions = { mcpServers: boolean };
export type ConfigOptionRequestOptions = { optionTypeTag: boolean };

function configOptionEntry(
  option: InitialConfigOption,
  optionTypeTag: boolean,
): { configId: string; type?: "boolean" | "id"; value: string | boolean } {
  if (typeof option.value === "boolean") {
    return { configId: option.configId, type: "boolean", value: option.value };
  }
  return optionTypeTag
    ? { configId: option.configId, type: "id", value: option.value }
    : { configId: option.configId, value: option.value };
}

export function requestNewSession(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  params: NewSessionParams,
  options: NewSessionRequestOptions,
): Promise<NewSessionResult> {
  return agent.request<NewSessionResult>(methods.session.new, {
    cwd: params.cwd,
    ...(options.mcpServers ? { mcpServers: [] } : {}),
    ...(params.configOptions !== undefined
      ? { configOptions: params.configOptions.map((option) => configOptionEntry(option, options.optionTypeTag)) }
      : {}),
  }, { cancellationSignal: params.signal });
}

export function requestSessionOptions(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  params: SessionOptionsParams,
): Promise<SessionOptionsResult> {
  return agent.request<SessionOptionsResult>(
    methods.session.options,
    { cwd: params.cwd },
    { cancellationSignal: params.signal },
  );
}

export function requestListSessions(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  params: { cwd: string; cursor?: string },
  signal?: AbortSignal,
): Promise<unknown> {
  const request = { cwd: params.cwd, ...(params.cursor !== undefined ? { cursor: params.cursor } : {}) };
  return agent.request(methods.session.list, request, { cancellationSignal: signal });
}

export async function requestCloseSession(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  sessionId: string,
): Promise<void> {
  await agent.request(methods.session.close, { sessionId });
}

export async function requestForkSession(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  params: ForkSessionParams,
  options: ForkSessionRequestOptions,
): Promise<string> {
  const response = await agent.request<{ sessionId: string }>(
    methods.session.fork,
    {
      sessionId: params.sessionId,
      cwd: params.cwd,
      ...(options.mcpServers ? { mcpServers: [] } : {}),
      ...(params.cursorId !== undefined ? { cursorId: params.cursorId } : {}),
    },
    { cancellationSignal: params.signal },
  );
  return response.sessionId;
}

export async function requestSetTitle(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  sessionId: string,
  title: string,
  signal?: AbortSignal,
): Promise<string> {
  const response = await agent.request<{ title: string }>(
    methods.session.setTitle,
    { sessionId, title },
    { cancellationSignal: signal },
  );
  return response.title;
}

export async function requestDeleteSession(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  sessionId: string,
  signal?: AbortSignal,
): Promise<void> {
  await agent.request(methods.session.delete, { sessionId }, { cancellationSignal: signal });
}

export function notifySessionCancel(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  sessionId: string,
): Promise<void> {
  return agent.notify(methods.session.cancel, { sessionId });
}

export function requestSetConfigOption(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  params: SetConfigOptionParams,
  options: ConfigOptionRequestOptions,
): Promise<{ configOptions?: unknown }> {
  const entry = configOptionEntry({ configId: params.configId, value: params.value }, options.optionTypeTag);
  return agent.request<{ configOptions?: unknown }>(
    methods.session.setConfigOption,
    { sessionId: params.sessionId, ...entry },
    { cancellationSignal: params.signal },
  );
}

export function requestAuthStatus(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  signal?: AbortSignal,
): Promise<unknown> {
  return agent.request(methods.auth.status, {}, { cancellationSignal: signal });
}

export function requestQuotaStatus(
  agent: AgentRequester,
  methods: SessionRequestMethods,
  signal?: AbortSignal,
): Promise<unknown> {
  return agent.request(methods.quota.status, {}, { cancellationSignal: signal });
}

export async function requestAuthenticate(
  agent: AgentRequester,
  authMethodNames: AuthMethodNames,
  methodId: string,
  signal?: AbortSignal,
): Promise<void> {
  await agent.request(authMethodNames.login, { methodId }, { cancellationSignal: signal });
}

export async function requestLogout(
  agent: AgentRequester,
  authMethodNames: AuthMethodNames,
  signal?: AbortSignal,
): Promise<void> {
  await agent.request(authMethodNames.logout, {}, { cancellationSignal: signal });
}
