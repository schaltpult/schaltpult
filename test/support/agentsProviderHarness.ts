// Shared agents-view provider fixture: the real compiled provider under the
// shared vscode stub, with correctly typed default deps and action doubles.
import { noopLog } from "../../src/util/log.js";
import type { AgentsSnapshot } from "../../src/agentsView/contract.js";
import type { AgentsValidatorState } from "../../src/agentsView/intentValidator.js";
import { loadProviderModule } from "./providerModule.js";
import type { Uri } from "vscode";

export type AgentsProviderModule = typeof import("../../src/agentsView/provider.js");
export type AgentsProviderDeps = Parameters<AgentsProviderModule["createAgentsProvider"]>[0];
export type AgentsActions = AgentsProviderDeps["actions"];

/** vscode.Uri stub: the provider only reads it through `toString`. */
const EXTENSION_URI = { toString: () => "file:///ext" } as unknown as Uri;

const EMPTY_PROJECTION: Omit<AgentsSnapshot, "rev"> = { rows: [], focusedRowId: null };
const EMPTY_VALIDATOR_STATE: AgentsValidatorState = { agentNames: [], sessionIds: [], sessionRows: [] };

/** Every provider action as an inert typed double; `onCall` observes routing. */
export function agentsProviderActions(onCall?: (action: keyof AgentsActions) => void): AgentsActions {
  const called = (action: keyof AgentsActions): void => { onCall?.(action); };
  return {
    refresh: () => called("refresh"),
    expandAgent: () => called("expandAgent"),
    collapseAgent: () => called("collapseAgent"),
    chooseFolder: () => called("chooseFolder"),
    addAgent: () => called("addAgent"),
    editAgent: () => called("editAgent"),
    removeAgent: () => called("removeAgent"),
    copySessionId: () => called("copySessionId"),
    forgetSession: () => called("forgetSession"),
    deleteSession: () => called("deleteSession"),
    loadMore: () => called("loadMore"),
    openSession: () => called("openSession"),
    consent: () => called("consent"),
    authenticate: () => called("authenticate"),
  };
}

/** Complete typed provider deps; tests override only the fields they drive. */
export function agentsProviderDeps(overrides: Partial<AgentsProviderDeps> = {}): AgentsProviderDeps {
  return {
    extensionUri: EXTENSION_URI,
    project: () => EMPTY_PROJECTION,
    validatorState: () => EMPTY_VALIDATOR_STATE,
    actions: agentsProviderActions(),
    log: noopLog,
    ...overrides,
  };
}

export function loadAgentsProvider(overrides: Partial<AgentsProviderDeps> = {}) {
  const providerModule = loadProviderModule<AgentsProviderModule>(
    require.resolve("../../src/agentsView/provider.js"),
  );
  return providerModule.createAgentsProvider(agentsProviderDeps(overrides));
}
