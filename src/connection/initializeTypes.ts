// Initialize-result shapes shared by connection.ts and the protocol peer port.
// A leaf module, so neither imports the other for types.

/** Per-field §2.4 view of `initialize.agentCapabilities`: `true` = advertised. */
export type CapabilityRecord = {
  loadSession: boolean;
  prompt: boolean;
  mcp: boolean;
  session: boolean;
  /** §2.4 session-method gates (empty-object entries count as advertised). */
  sessionList: boolean;
  sessionResume: boolean;
  sessionClose: boolean;
  auth: boolean;
  providers: boolean;
  nes: boolean;
  /** PromptCapabilities inner gates (strict true). */
  promptImage: boolean;
  promptAudio: boolean;
  promptEmbeddedContext: boolean;
};

/** Guarded view of an advertised `AuthMethod` (untrusted agent payload). */
export type AuthMethodView = {
  id: string;
  name: string;
  type: "agent" | "terminal";
  description?: string;
  /** Terminal-type only: literal args appended to the configured invocation. */
  args?: string[];
  /** Terminal-type only: env overriding same-named base variables. Never logged. */
  env?: Record<string, string>;
};

export type InitializeResult = {
  protocolVersion: number;
  /** v1 agents may omit it; v2 requires it. */
  agentInfo?: { name: string; version: string };
  capabilities: PeerCapabilities;
  authMethods: AuthMethodView[];
};

/**
 * Capability record every connection reports after initialize. The extra
 * fields are the v1 markers the app needs for v2-era decisions; on v1 they
 * follow `sessionCapabilities.delete` / `sessionCapabilities.title` /
 * `sessionCapabilities.additionalDirectories` and `mcpCapabilities.http`,
 * while `mcpStdio` is implicit (v1 always allows it).
 */
export type PeerCapabilities = CapabilityRecord & {
  sessionDelete: boolean;
  /** `session/set_title`: v1 `sessionCapabilities.title`, v2 `session.title`. */
  sessionTitle: boolean;
  /** `session/fork`: v1 `sessionCapabilities.fork`, v2 `session.fork`. */
  sessionFork: boolean;
  /** `session/options`: v1 `sessionCapabilities.options`, v2 `session.options`. */
  sessionOptions: boolean;
  /** `auth/status` and `auth/status_update`. */
  authStatus: boolean;
  /** `quota/status` and `quota/status_update`. */
  quota: boolean;
  /** Sign-out: v1 `auth.logout`; v2 every agent with a non-empty `authMethods`. */
  authLogout: boolean;
  additionalDirectories: boolean;
  mcpStdio: boolean;
  mcpHttp: boolean;
  /** v2 extension: `$/cancel_request` may cancel one held `session/prompt`;
   *  advertised as `capabilities.session.prompt._meta["dev.schaltpult/heldPromptCancel"]`. */
  heldPromptCancel: boolean;
};
