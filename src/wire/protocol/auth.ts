// Browser-safe wire contract: auth card and account quota DTOs.
// Type-only — no runtime imports.

/** One effective agent definition + method env overlay. Only these
 * overlays cross the wire — never the shell environment, PATH or credentials
 * outside them. Values are displayed/copied as inert literals. */
export type AuthManualEnvView = { name: string; value: string; source: "agentDefinition" | "method" };

/** One terminal-type method as truthful manual guidance. The
 * executable/args/cwd/env/copyText block is omitted together when the host
 * cannot compose it; `copyText` is the exact host-composed block. */
export type AuthManualMethodView = {
  id: string;
  name: string;
  description?: string;
  /** The active launch agent definition's command, verbatim. */
  executable?: string;
  /** agent definition args followed by the method args, each element literal. */
  args?: string[];
  /** The chat's absolute working directory. */
  cwd?: string;
  env?: AuthManualEnvView[];
  /** Deterministic POSIX-single-quoted block; byte-identical to the display. */
  copyText?: string;
};

/** Inline auth card. `methods` carries agent-type
 * methods only (the one executable path); terminal methods appear only as
 * manual guidance. All fields beyond the pre-phase shape are optional —
 * `terminal-waiting` stays tolerated for the native renderer. */
export type AuthCardMessage = {
  t: "auth";
  chatId: string;
  state:
    | "waiting-pick"
    | "agent-running"
    | "terminal-waiting"
    | "manual-waiting"
    | "setup-failed"
    | "auth-failed"
    | "dismissed"
    | "none";
  methods: { id: string; name: string; type: string; description?: string }[];
  manualMethods?: AuthManualMethodView[];
  /** Live retention fact, recomputed on every projection — never cached. */
  retainedEstablishment?: boolean;
  failure?: "method-failed" | "establishment-failed";
};

/** The inline auth-card states the host gate accepts; "none" stays only on the wire card. */
export type AuthCardState = Exclude<AuthCardMessage["state"], "none">;

/** One limit of the account, as far as the agent reported it. */
export type QuotaMeterView = {
  label: string;
  /** Used, in percent; can be above 100. */
  percent?: number;
  /** `12.40 USD of 50.00 USD`. */
  amount?: string;
  /** Epoch ms. */
  resetsAt?: number;
  level?: "warning" | "exceeded";
};
export type QuotaPoolView = { label: string; note?: string; meters: QuotaMeterView[] };
/** The usage limits of the agent's account, in its order. */
export type QuotaView = { pools: QuotaPoolView[] };

/** The agent's account, for display only. `text` is the host-composed state sentence. */
export type AuthAccountView = {
  text: string;
  accounts: { label: string; detail: string }[];
  signIn: boolean;
  signOut: boolean;
};
