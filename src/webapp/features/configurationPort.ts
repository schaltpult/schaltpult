// The one port shared by the agent-management drawer's parts: the feature
// context, the draft state, the DOM handles and the controller methods each
// renderer or frame handler calls.

import type { AgentDefinitionsCore, AgentDraftState } from "../../client/agentDefinitions.js";
import type { ClientHttp } from "../../client/ports.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import type { AdvertisedSessionOption } from "../../domain/acpProjection.js";
import type { ManagementFormValues } from "../../discovery/agentConfig.js";
import type {
  AgentDefinition, AgentRemovalPlan, AgentScope, ConfigurationEntry, ConfigurationFacts, Rejection,
} from "../../presentation/agentManagement.js";
import type { ArgumentListEditor } from "../../webview/argumentList.js";
import type { ClientCommand } from "../../wire/clientCommands.js";
import type { ServerFrameOf } from "../../wire/standaloneFrames.js";
import type { ShellController } from "../shell.js";
import type { ConfigurationDom } from "./configurationDom.js";

export type ConfigurationFeatureCtx = {
  readonly http: ClientHttp;
  readonly shell: ShellController;
  readonly drawerHome: HTMLElement;
  readonly session: Pick<ViewSessionState, "selection">;
  postToHost(message: ClientCommand): void;
  showRefusal(reason: string): void;
  refreshLauncher(): void;
  openDrawer(key: "agent-management"): void;
};

type EnvRow = { key: HTMLInputElement; value: HTMLInputElement; row: HTMLElement };

export type ConfigurationDraft = AgentDraftState & {
  argsEditor: ArgumentListEditor;
  envRows: EnvRow[];
};

/** The state the renderers and the controller share. */
export type ConfigurationViewState = {
  configurationDraft: ConfigurationDraft | undefined;
};

export type ConfigurationPendingState = {
  editorOpen: { name: string; raw: boolean } | undefined;
  useCurrent: boolean;
};

export type ConfigurationView = {
  applyFormValues(values: ManagementFormValues, agentName: string): void;
  renderEnvRows(env: Record<string, string>): void;
  appendEnvRow(key: string, value: string): void;
  renderHiddenOptions(agentName: string | undefined, hidden: readonly string[]): void;
  readHiddenOptions(): string[];
  showConfigurationChangedNotice(): void;
  renderConfigurationConflict(rejection: Rejection): void;
  renderRejectedRemoval(rejection: Rejection): void;
  renderRemovalPlan(plan: AgentRemovalPlan, renewed: boolean): void;
  renderRemovalPartial(message: ServerFrameOf<"configuration/removal-partial">): void;
  renderConfigurationList(): void;
};

export type ConfigurationRaw = {
  /** Keeps typed text; text nobody changed follows the form. */
  reopenRawView(): void;
  hideRawView(): void;
  openRawView(entry?: ConfigurationEntry): void;
  /** Replace the raw text with the current value without opening the raw view. */
  refreshRawView(definition: AgentDefinition, agentName: string): void;
  /** False when the text was refused; the reason stays beside it. */
  applyRawJson(): boolean;
  /** Drops the text, for a new draft. */
  clearRawView(): void;
  /** What a save has to do with the raw text: nothing, apply it first, or let the user choose. */
  pendingRawEdits(): "none" | "apply" | "both";
};

export type ConfigurationPort = ConfigurationView & ConfigurationRaw & {
  readonly ctx: ConfigurationFeatureCtx;
  readonly state: ConfigurationViewState;
  readonly pending: ConfigurationPendingState;
  readonly dom: ConfigurationDom;
  readonly argsEditor: ArgumentListEditor;
  core: AgentDefinitionsCore<ConfigurationDraft>;
  currentConfigurationFacts(): ConfigurationFacts | undefined;
  rememberManagementEntries(projectId: string, entries: ConfigurationEntry[]): void;
  advertisedOptionsFor(agentName: string | undefined): readonly AdvertisedSessionOption[];
  setConfigurationStatus(text: string, result: string): void;
  requestRemoval(name: string): void;
  requestOverrideRemoval(entry: ConfigurationEntry): void;
  hideConfigurationNotice(): void;
  hideConfigurationConflict(): void;
  readEnvRows(): { env: Record<string, string>; error?: string };
  updateConfigurationPreview(): void;
  preselectedScope(): "global" | "project";
  syncConfigurationListVisibility(): void;
  openConfigurationEditor(entry?: ConfigurationEntry, raw?: boolean): void;
  submitConfiguration(explicitRevision?: string | null): void;
  useCurrentConfigurationValue(): void;
  syncConfigurationChangedNotice(): void;
  continueFromSaved(name: string, scope: AgentScope, revision: string): void;
  closeConfigurationForm(): void;
  hideRemovalPlan(): void;
  refreshConfiguration(): Promise<void>;
};
