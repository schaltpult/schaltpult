// "Agent definitions" in the menu: list, add, edit and remove agents. The
// drafts live in the shared client core, so Esc never loses what was typed.

import { SHARED_TERMS } from "../presentation/commandCopy.js";
import type { ClientCommand } from "../wire/clientCommands.js";
import type { ManagementFormValues } from "../discovery/agentConfig.js";
import type { AgentProtocol } from "../domain/agentProtocol.js";
import {
  createAgentDefinitionsCore, markDraftEdited, mapDraftStore, configurationFrameTable,
  type AdoptOutcome, type AgentDraftState, type AgentDefinitionsCore,
} from "../client/agentDefinitions.js";
import {
  AGENT_MANAGEMENT_COPY as COPY, agentProtocolLabel, definitionSummary, managementFacts,
  PROTOCOL_HINT, readEnvironment, removalPlanText, removeOverrideCommand,
  savePreview, SCOPE_HINT, storeNotice, confirmRemovalCommand,
  type AgentScope, type ConfigurationEntry, type ConfigurationFacts, type LayerRevisions,
} from "../presentation/agentManagement.js";
import { COMMAND_COPY, withEllipsis } from "../presentation/commandCopy.js";
import { SCOPE_LABELS } from "../presentation/scopeLabels.js";
import type { Dialog, MenuEntry, MenuPage } from "./chatMenu.js";
import { cleanLine, literalText } from "./sanitize.js";
import type { Theme } from "./theme.js";
import { choice, words } from "./questions.js";
import type { PromptRow } from "./views/promptPanel.js";
import { OFFLINE_COMMAND_NOTICE as OFFLINE } from "./offlineNotice.js";

const OTHER = "another client";

type AgentDefinitionsPort = {
  post(message: ClientCommand): void;
  live(): boolean;
  projectId(): string;
  /** The name of a project, for the chats that a removal stops. */
  nameOf(projectId: string): string;
  tell(text: string): void;
  changed(): void;
};

/** One typed text. `locked`: it holds what one line cannot show, so it is only
 * displayed and saved as it is. */
type Field = { readonly id: string; value: string; readonly locked: boolean };

type Draft = AgentDraftState & {
  /** Counts up when all values are replaced, so that the inputs are built again. */
  version: number;
  name: Field;
  displayName: Field;
  command: Field;
  args: Field[];
  env: { readonly key: Field; readonly value: Field }[];
  hiddenOptions: string[];
  protocol: AgentProtocol;
};

export type AgentDefinitions = ReturnType<typeof createAgentDefinitions>;

export function createAgentDefinitions(port: AgentDefinitionsPort) {
  let asked = false;
  /** By the name of the edited agent; "" is the new one. */
  const drafts = new Map<string, Draft>();
  let fields = 0;

  let core: AgentDefinitionsCore<Draft>;
  core = createAgentDefinitionsCore<Draft>({
    drafts: mapDraftStore(drafts),
    post: message => port.post(message),
    live: () => port.live(),
    entryOf: name => core.entryOf(port.projectId(), name),
    nameOf: port.nameOf,
    valuesOf: draft => valuesOf(draft),
    envProblemOf: draft => readEnvironment(envRows(draft)).error,
    applyValues: (draft, values) => fill(draft, values),
    createDraft: (editingName, scope, revisions) => newDraft(editingName, scope, revisions),
    nameOfDraft: draft => draft.name.value,
    otherClient: OTHER,
    offlineNotice: OFFLINE,
    adoptClean: true,
    guardPlanByName: true,
  });

  function read(): void {
    if (!port.live()) return;
    asked = true;
    port.post({ command: "configuration/read" });
  }

  const entryOf = (name: string): ConfigurationEntry | undefined => core.entryOf(port.projectId(), name);
  const field = (value: string): Field => ({ id: `field:${++fields}`, value, locked: value !== "" && cleanLine(value) !== value });

  function fill(draft: Draft, values: ManagementFormValues): void {
    Object.assign(draft, {
      displayName: field(values.displayName), command: field(values.command), args: values.args.map(field),
      env: Object.entries(values.env).map(([key, value]) => ({ key: field(key), value: field(value) })),
      hiddenOptions: values.hiddenOptions, protocol: values.protocol,
      version: draft.version + 1, dirty: false, overtaken: false, problem: undefined, rejection: undefined,
    });
  }

  const newDraft = (editingName: string | null, scope: AgentScope, revisions: LayerRevisions): Draft => ({
    editingName, version: 0, name: field(editingName ?? ""), displayName: field(""), command: field(""), args: [], env: [], hiddenOptions: [],
    protocol: "v1", scope, revisions, dirty: false, edits: 0, overtaken: false, saving: false,
  });

  const envRows = (draft: Draft) => draft.env.map(row => ({ key: row.key.value, value: row.value.value }));

  function valuesOf(draft: Draft): ManagementFormValues {
    return {
      name: draft.name.value, displayName: draft.displayName.value, command: draft.command.value, args: draft.args.map(entry => entry.value),
      env: readEnvironment(envRows(draft)).env, protocol: draft.protocol, hiddenOptions: draft.hiddenOptions,
    };
  }

  function announce(outcome: AdoptOutcome): void {
    if (outcome.kind === "gone") port.tell(COPY.gone);
    else if (outcome.kind === "refused") port.tell(cleanLine(outcome.problem));
  }

  function save(draft: Draft, revision: string | null = draft.revisions[draft.scope]): void {
    const result = core.saveDraft(draft, { revision });
    if (result.ok || result.kind === "busy") return;
    draft.problem = result.problem;
    port.tell(cleanLine(result.problem));
  }

  /** Give up the typed values for the stored ones. */
  function adopt(draft: Draft): void {
    announce(core.adoptDraft(draft));
  }

  function finish(text: string): void {
    port.tell(cleanLine(text));
    read();
  }

  const frames = configurationFrameTable({
    "configuration/management": message => {
      if (message.projectId !== port.projectId()) return;
      core.setFacts(port.projectId(), managementFacts(message));
      for (const outcome of core.noteFacts()) announce(outcome);
    },
    // It carries no environment values, so it only says that something changed.
    "configuration/effective": message => { if (asked && message.projectId === port.projectId()) read(); },
    "configuration/saved": message => {
      const result = core.settleSaved(message);
      if (result.current && result.draft !== undefined) result.draft.saved = result.saved.text;
      port.tell(cleanLine(result.saved.text));
      read();
    },
    "configuration/rejected": message => {
      const result = core.reject(message);
      const draft = message.operation === "remove" ? undefined : (result.current ? result.draft : undefined);
      if (draft !== undefined) {
        if (result.refused === undefined) draft.rejection = result.conflict;
        else { draft.problem = result.refused.text; port.tell(cleanLine(result.refused.text)); }
      } else if (core.removal() !== undefined) {
        if (result.refused === undefined) core.rejectRemoval(result.removalConflict!);
        else core.endRemoval(result.refused.text);
      }
      read();
    },
    "configuration/removal-plan": message => { core.applyPlan(message.plan, false); },
    "configuration/removal-renewed": message => { core.applyPlan(message.plan, true); },
    "configuration/removal-refused": message => finish(core.removalRefused(message.name).text),
    "configuration/removal-inert": () => finish(core.removalInert().text),
    "configuration/removal-complete": message => finish(core.removalComplete(message).text),
    "configuration/removal-partial": message => finish(core.removalPartial(message).text),
    "configuration/removal-cancelled": () => finish(core.removalCancelled().text),
    "configuration/removed": message => finish(core.overrideRemoved(message).text),
  }, port.changed);

  return {
    frames,
    /** Reads them when nobody did yet. */
    facts(): ConfigurationFacts | undefined {
      if (!asked) read();
      return core.factsOf(port.projectId());
    },
    read, entryOf, draftOf: (name?: string) => core.draftOf(name), valuesOf, save, adopt, field,
    askRemoval: (name: string, scope: AgentScope) => core.askRemoval(name, scope),
    sendRemoval: (target: Parameters<AgentDefinitionsCore<Draft>["sendRemoval"]>[0], message: ClientCommand) => core.sendRemoval(target, message),
    hasDraft: (name: string | undefined): boolean => core.hasDraft(name),
    discard: (draft: Draft): void => core.discardDraft(draft),
    projectName: port.nameOf,
    cancelPlan: (): void => core.cancelPlan(),
    disconnected(): void {
      asked = false;
      const draft = core.disconnected();
      if (draft !== undefined) draft.problem = COPY.lost;
    },
  };
}

type AgentDefinitionsHost = { close(): void; newChat(): void };

/** The form for one agent; without a name for a new one. */
export function agentForm(agents: AgentDefinitions, theme: Theme, host: AgentDefinitionsHost, name?: string): Dialog {
  const opened = agents.draftOf(name);
  const title = name === undefined ? COPY.add : `Edit ${cleanLine(name)}`;
  const close = choice("Close", host.close);
  if (opened === undefined) {
    return () => ({ key: "agent:missing", title, rows: [words("This terminal client cannot edit this definition. Use the web app."), close] });
  }
  const draft = opened;
  const touch = (): void => { markDraftEdited(draft); };
  const heading = (text: string): PromptRow => words(theme.bold(text));
  const input = (field: Field): PromptRow => field.locked
    ? words(`${literalText(field.value)} ${theme.dim("(holds characters that one line cannot show; change it in the web app)")}`)
    : { kind: "input", id: field.id, value: field.value, set: next => { if (next !== field.value) { field.value = next; touch(); } } };
  const option = <T extends string>(label: string, value: T, current: T, set: (value: T) => void): PromptRow =>
    ({ kind: "option", mark: value === current ? "(o)" : "( )", label, run: () => { set(value); touch(); } });

  return () => {
    const key = `agent:${draft.editingName ?? ""}:${draft.version}`;
    if (draft.saved !== undefined) {
      return { key: `${key}:saved`, title, rows: [words(cleanLine(draft.saved)), close, choice(withEllipsis(COMMAND_COPY["chat.new"].label), () => { host.close(); host.newChat(); })] };
    }
    if (draft.saving) return { key: `${key}:saving`, title, rows: [words(COPY.saving)] };
    const { rejection } = draft;
    if (rejection !== undefined) {
      return {
        key: `${key}:conflict`, title,
        rows: [
          words(rejection.heading), words(cleanLine(rejection.detail)),
          choice("Back to my text", () => { draft.rejection = undefined; }),
          choice(COPY.applyMine, () => agents.save(draft, rejection.revision)),
          choice(COPY.useCurrent, () => agents.adopt(draft)),
        ],
      };
    }
    const values = agents.valuesOf(draft);
    return {
      key, title,
      rows: [
        ...(draft.overtaken ? [words(theme.warning(COPY.changed(OTHER)))] : []),
        ...(draft.editingName === null ? [heading("Name"), input(draft.name)] : []),
        heading("Display name"), input(draft.displayName),
        heading("Command"), input(draft.command),
        heading("ACP protocol"), words(theme.dim(PROTOCOL_HINT)),
        ...(["v1", "v2", "auto"] as const).map(protocol => option(agentProtocolLabel(protocol), protocol, draft.protocol, next => { draft.protocol = next; })),
        heading("Arguments, one in each line"),
        ...draft.args.flatMap((field, index) => [input(field), choice(`Remove argument ${index + 1}`, () => { draft.args = draft.args.filter(entry => entry !== field); touch(); })]),
        choice("Add an argument", () => { draft.args = [...draft.args, agents.field("")]; touch(); }),
        heading("Environment"),
        ...draft.env.flatMap((row, index) => [
          words(theme.dim(`Name and value ${index + 1}`)), input(row.key), input(row.value),
          choice(`Remove value ${index + 1}`, () => { draft.env = draft.env.filter(entry => entry !== row); touch(); }),
        ]),
        choice("Add an environment value", () => { draft.env = [...draft.env, { key: agents.field(""), value: agents.field("") }]; touch(); }),
        heading("Save for"), words(theme.dim(SCOPE_HINT)),
        ...(["global", "project"] as const).map(scope => option(SCOPE_LABELS[scope], scope, draft.scope, next => { draft.scope = next; })),
        ...(draft.hiddenOptions.length === 0 ? [] : [words(theme.dim("Its hidden options stay as they are; change them in the web app."))]),
        words(theme.dim(cleanLine(savePreview(values, draft.scope, agents.entryOf(values.name))))),
        ...(draft.problem === undefined ? [] : [words(theme.error(cleanLine(draft.problem)))]),
        choice(COPY.save, () => agents.save(draft)),
        choice(draft.dirty ? "Discard" : COPY.cancel, () => { agents.discard(draft); host.close(); }),
        ...(draft.overtaken ? [choice(COPY.useCurrent, () => agents.adopt(draft))] : []),
      ],
    };
  };
}

function removalDialog(agents: AgentDefinitions, host: AgentDefinitionsHost, name: string, scope: AgentScope): Dialog {
  const removal = agents.askRemoval(name, scope);
  return () => {
    const { state } = removal;
    const title = `Remove ${cleanLine(name)}`;
    const key = `agent-removal:${name}:${state.at}`;
    if (state.at === "waiting" || state.at === "done") return { key, title, rows: [words(cleanLine(state.text)), choice("Close", host.close)] };
    if (state.at === "rejected") {
      const { heading, detail, revision } = state.rejection;
      return {
        key, title,
        rows: [
          words(heading), words(cleanLine(detail)), choice("Close", host.close),
          ...(revision === null ? [] : [choice(COPY.retryRemoval, () => agents.sendRemoval(removal, removeOverrideCommand(name, revision)))]),
        ],
      };
    }
    const plan = state.at === "plan" ? state.plan
      : { name, scope: "project" as const, entryRevision: state.revision, revision: "", affected: [], reveals: state.reveals };
    const copy = removalPlanText(plan, agents.projectName);
    const renewed = state.at === "plan" && state.renewed;
    return {
      key: `${key}:${renewed}:${JSON.stringify(plan.affected)}`, title: cleanLine(copy.title),
      rows: [
        ...(renewed ? [words(COPY.renewed)] : []),
        words(copy.scope), words(cleanLine(copy.affected)), words(copy.reveals),
        choice("Keep it", () => { if (state.at === "plan") agents.cancelPlan(); host.close(); }),
        choice(renewed ? COPY.confirmRenewed : COPY.confirmRemoval, () => agents.sendRemoval(removal, state.at === "plan"
          ? confirmRemovalCommand(name)
          : removeOverrideCommand(name, state.revision))),
      ],
    };
  };
}

/** What can be done with one definition. */
export function agentDefinitionPage(agents: AgentDefinitions, theme: Theme, host: AgentDefinitionsHost, name: string): MenuPage {
  const entry = (): ConfigurationEntry | undefined => agents.entryOf(name);
  return {
    title: cleanLine(name),
    empty: SHARED_TERMS.emptyStates.panelEmpty.agentDefinitionGone,
    note: () => (["global", "project"] as const).flatMap(scope => {
      const layer = entry()?.layers[scope];
      return layer === undefined ? [] : [`${SCOPE_LABELS[scope]}: ${cleanLine(definitionSummary(layer.agentDefinition))}.`];
    }).join(" "),
    entries: () => {
      const { global, project } = entry()?.layers ?? {};
      if (global === undefined && project === undefined) return [];
      return [
        { id: "edit", label: withEllipsis(agents.hasDraft(name) ? "Go on editing" : "Edit"), ask: () => agentForm(agents, theme, host, name) },
        ...(project === undefined ? [] : [{ id: "remove-project", label: withEllipsis("Remove from this project"), ask: () => removalDialog(agents, host, name, "project") }]),
        ...(global === undefined ? [] : [{ id: "remove-global", label: withEllipsis("Remove for all projects"), ask: () => removalDialog(agents, host, name, "global") }]),
      ];
    },
  };
}

export function agentDefinitionsPage(agents: AgentDefinitions, theme: Theme, host: AgentDefinitionsHost): MenuPage {
  agents.read();

  return {
    title: COPY.title,
    note: () => {
      const facts = agents.facts();
      const notice = storeNotice(facts);
      return facts === undefined ? COPY.loading : notice !== undefined ? cleanLine(notice.text) : facts.entries.length === 0 ? COPY.empty : SCOPE_HINT;
    },
    entries: () => [
      { id: "add", label: withEllipsis(agents.hasDraft(undefined) ? `${COPY.add}: go on` : COPY.add), ask: () => agentForm(agents, theme, host) },
      ...(agents.facts()?.entries ?? []).map((entry): MenuEntry => ({
        id: `agent:${entry.name}`, label: cleanLine(entry.agentDefinition.displayName ?? "") || cleanLine(entry.name), mark: SCOPE_LABELS[entry.scope],
        detail: cleanLine(definitionSummary(entry.agentDefinition)), open: () => agentDefinitionPage(agents, theme, host, entry.name),
      })),
    ],
  };
}
