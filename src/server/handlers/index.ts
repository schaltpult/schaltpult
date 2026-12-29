// 8E4 (R-1, deferred 7E): the command-to-handler-family registry behind
// `attachView.dispatch`. Each family owns its command tuple, a type predicate
// that narrows `AuthorizedCommand` to the family's member type, and the key of
// its instantiated handler module. `familyOf` is the only lookup the channel
// needs; `dispatchAuthorized` routes one authorized command to its module.
// A command with no registered family is not dispatched: the old switch had no
// `default` and fell out silently, and this registry keeps that behaviour.
import type { AuthorityCommand } from "../../protocol/commandTable.js";
import type { AuthorizedCommand, AuthorizedOf } from "../authority/types.js";
import { AGENTS_DISCOVERY_COMMANDS, type AgentsDiscoveryHandlers } from "./agentsDiscovery.js";
import { CHAT_COMPOSER_COMMANDS, type ChatComposerHandlers } from "./chatComposer.js";
import { CHAT_INTERACTIONS_COMMANDS, type ChatInteractionsHandlers } from "./chatInteractions.js";
import { CHAT_STOP_COMMANDS, type ChatStopHandlers } from "./chatStop.js";
import { CHAT_TURN_RECOVERY_COMMANDS, type ChatTurnRecoveryHandlers } from "./chatTurnRecovery.js";
import { CONFIGURATION_COMMANDS, type ConfigurationHandlers } from "./configuration.js";
import { DIAGNOSTICS_COMMANDS, type DiagnosticsHandlers } from "./diagnostics.js";
import { FAILED_STOP_COMMANDS, type FailedStopHandlers } from "./failedStop.js";
import { FILES_CAPTURED_COMMANDS, type FilesCapturedHandlers } from "./filesCaptured.js";
import { LAUNCH_CONSENT_COMMANDS, type LaunchConsentHandlers } from "./launchConsent.js";
import { MESSAGES_COMMANDS, type MessagesHandlers } from "./messages.js";
import { OVERVIEW_ROOTS_COMMANDS, type OverviewRootsHandlers } from "./overviewRoots.js";
import { RECEIPTS_COMMANDS, type ReceiptsHandlers } from "./receipts.js";
import { SETTINGS_COMMANDS, type SettingsHandlers } from "./settings.js";
import { SUBAGENT_CONTROL_COMMANDS, type SubagentControlHandlers } from "./subagentControl.js";
import { AGENTS_BROWSE_COMMANDS, type AgentsBrowseHandlers } from "./agentsBrowse.js";
import { PROJECT_FEED_COMMANDS, type ProjectFeedHandlers } from "./projectFeed.js";
import { TAB_COMMANDS, type TabHandlers } from "./tab.js";

/** The instantiated handler module for each family key. */
export type HandlerFamilyModules = {
  readonly launchConsent: LaunchConsentHandlers;
  readonly settings: SettingsHandlers;
  readonly filesCaptured: FilesCapturedHandlers;
  readonly configuration: ConfigurationHandlers;
  readonly diagnostics: DiagnosticsHandlers;
  readonly chatComposer: ChatComposerHandlers;
  readonly chatTurnRecovery: ChatTurnRecoveryHandlers;
  readonly chatInteractions: ChatInteractionsHandlers;
  readonly chatStop: ChatStopHandlers;
  readonly receipts: ReceiptsHandlers;
  readonly overviewRoots: OverviewRootsHandlers;
  readonly subagentControl: SubagentControlHandlers;
  readonly agentsDiscovery: AgentsDiscoveryHandlers;
  readonly failedStop: FailedStopHandlers;
  readonly tab: TabHandlers;
  readonly messages: MessagesHandlers;
  readonly projectFeed: ProjectFeedHandlers;
  readonly agentsBrowse: AgentsBrowseHandlers;
};

type HandlerFamilyKey = keyof HandlerFamilyModules;

type HandlerFamilyDefinition<
  K extends HandlerFamilyKey,
  C extends readonly AuthorityCommand[],
> = {
  readonly key: K;
  readonly commands: C;
  readonly isAuthorized: (authorized: AuthorizedCommand) => authorized is AuthorizedOf<C[number]>;
  readonly takesEnvelope: boolean;
  /** Route one authorized command to this family's module. */
  dispatch(handlers: HandlerFamilyModules, authorized: AuthorizedCommand, envelope: Record<string, unknown>): unknown;
};

function defineFamily<K extends HandlerFamilyKey, const C extends readonly AuthorityCommand[]>(
  key: K,
  commands: C,
  options: { readonly envelope?: boolean } = {},
): HandlerFamilyDefinition<K, C> {
  const set: ReadonlySet<string> = new Set(commands);
  const takesEnvelope = options.envelope === true;
  const isAuthorized = (authorized: AuthorizedCommand): authorized is AuthorizedOf<C[number]> => set.has(authorized.command);
  return {
    key,
    commands,
    takesEnvelope,
    isAuthorized,
    dispatch(handlers, authorized, envelope) {
      if (!isAuthorized(authorized)) return undefined;
      // The module's own handle signature is checked where the module is
      // created; this is the one place the registry selects between the
      // one-argument and envelope-taking forms.
      const handler = handlers[key] as unknown as {
        handle(authorized: AuthorizedOf<C[number]>, envelope?: Record<string, unknown>): unknown;
      };
      return takesEnvelope ? handler.handle(authorized, envelope) : handler.handle(authorized);
    },
  };
}

const launchConsentFamily = defineFamily("launchConsent", LAUNCH_CONSENT_COMMANDS);
const settingsFamily = defineFamily("settings", SETTINGS_COMMANDS);
const filesCapturedFamily = defineFamily("filesCaptured", FILES_CAPTURED_COMMANDS);
const configurationFamily = defineFamily("configuration", CONFIGURATION_COMMANDS);
const diagnosticsFamily = defineFamily("diagnostics", DIAGNOSTICS_COMMANDS, { envelope: true });
const chatComposerFamily = defineFamily("chatComposer", CHAT_COMPOSER_COMMANDS, { envelope: true });
const chatTurnRecoveryFamily = defineFamily("chatTurnRecovery", CHAT_TURN_RECOVERY_COMMANDS, { envelope: true });
const chatInteractionsFamily = defineFamily("chatInteractions", CHAT_INTERACTIONS_COMMANDS);
const chatStopFamily = defineFamily("chatStop", CHAT_STOP_COMMANDS);
const receiptsFamily = defineFamily("receipts", RECEIPTS_COMMANDS);
const overviewRootsFamily = defineFamily("overviewRoots", OVERVIEW_ROOTS_COMMANDS);
const subagentControlFamily = defineFamily("subagentControl", SUBAGENT_CONTROL_COMMANDS);
const agentsDiscoveryFamily = defineFamily("agentsDiscovery", AGENTS_DISCOVERY_COMMANDS);
const failedStopFamily = defineFamily("failedStop", FAILED_STOP_COMMANDS);
const tabFamily = defineFamily("tab", TAB_COMMANDS, { envelope: true });
const messagesFamily = defineFamily("messages", MESSAGES_COMMANDS);
const agentsBrowseFamily = defineFamily("agentsBrowse", AGENTS_BROWSE_COMMANDS);
const projectFeedFamily = defineFamily("projectFeed", PROJECT_FEED_COMMANDS);

/** Every handler family: key, command tuple and narrowing predicate. The
 * literal tuple type is kept here so the compile-time guards below see the
 * exact command names; the exported list widens only the tuple shape. */
const FAMILY_DEFINITIONS = [
  launchConsentFamily,
  settingsFamily,
  filesCapturedFamily,
  configurationFamily,
  diagnosticsFamily,
  chatComposerFamily,
  chatTurnRecoveryFamily,
  chatInteractionsFamily,
  chatStopFamily,
  receiptsFamily,
  overviewRootsFamily,
  subagentControlFamily,
  agentsDiscoveryFamily,
  failedStopFamily,
  tabFamily,
  messagesFamily,
  projectFeedFamily,
  agentsBrowseFamily,
] as const;

export const HANDLER_FAMILIES: readonly {
  readonly key: HandlerFamilyKey;
  readonly commands: readonly AuthorityCommand[];
  isAuthorized(authorized: AuthorizedCommand): boolean;
  dispatch(handlers: HandlerFamilyModules, authorized: AuthorizedCommand, envelope: Record<string, unknown>): unknown;
}[] =
  FAMILY_DEFINITIONS;

/** The command union every family tuple must stay inside (runtime mirror:
 * the coverage test). */
type RegisteredFamilyCommand = (typeof FAMILY_DEFINITIONS)[number]["commands"][number];

// Compile-time guard: a family tuple may not name a command outside the table.
const familyCommandsAreAuthorityCommands: Exclude<RegisteredFamilyCommand, AuthorityCommand> extends never ? true : never = true;
// Compile-time guard: every table command is registered to a family.
const everyAuthorityCommandHasFamily: Exclude<AuthorityCommand, RegisteredFamilyCommand> extends never ? true : never = true;
// Compile-time guard: every handler module key appears in the table.
type RegisteredFamilyKey = (typeof FAMILY_DEFINITIONS)[number]["key"];
const everyFamilyKeyRegistered: Exclude<HandlerFamilyKey, RegisteredFamilyKey> extends never ? true : never = true;
void familyCommandsAreAuthorityCommands;
void everyAuthorityCommandHasFamily;
void everyFamilyKeyRegistered;

const FAMILY_BY_COMMAND: ReadonlyMap<string, (typeof HANDLER_FAMILIES)[number]> = new Map(
  HANDLER_FAMILIES.flatMap(family => family.commands.map(command => [command, family] as const)),
);

/** The family key registered for a command, or undefined when none is. */
export function familyOf(command: string): HandlerFamilyKey | undefined {
  return FAMILY_BY_COMMAND.get(command)?.key;
}

/**
 * Routes one authorized command to its family module. Only the four families
 * whose `handle` takes the raw envelope receive it; every other handler keeps
 * its one-argument signature. A command without a family falls out silently.
 * Returns what the handler returned (3B: the channel runs it under the dispatcher
 * boundary, which reads a `Result`/`Failure` or a promise); today that is void.
 */
export function dispatchAuthorized(
  handlers: HandlerFamilyModules,
  authorized: AuthorizedCommand,
  envelope: Record<string, unknown>,
): unknown {
  const family = FAMILY_BY_COMMAND.get(authorized.command);
  if (family === undefined) return undefined;
  return family.dispatch(handlers, authorized, envelope);
}
