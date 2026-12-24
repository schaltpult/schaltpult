// "Agent definitions" in the menu: list, add, edit and remove agents. The
// drafts live here and not in the window, so Esc never loses what was typed.

import { agentDefinitionToManagementForm, type ManagementFormValues } from "../discovery/agentConfig.js";
import type { AgentProtocol } from "../domain/agentProtocol.js";
import { framesOf } from "../client/frameHandler.js";
import {
  adoptedRevisions, AGENT_MANAGEMENT_COPY as COPY, agentProtocolLabel, definitionSummary, formProblem, managementFacts, overrideRemovedText, PROTOCOL_HINT,
  readEnvironment, refusedText, rejectionOf, removalCompleteText, removalPartialText, removalPlanText, removeOverrideCommand, revisionsOf, saveCommand,
  savedText, savePreview, SCOPE_HINT, storeNotice,
  type AgentRemovalPlan, type AgentScope, type ConfigurationEntry, type ConfigurationFacts, type LayerRevisions, type Rejection,
} from "../presentation/agentManagement.js";
import { SCOPE_LABELS } from "../presentation/scopeLabels.js";
import type { Dialog, MenuEntry, MenuPage } from "./chatMenu.js";
import { cleanLine, literalText } from "./sanitize.js";
import type { Theme } from "./theme.js";
import type { PromptRow } from "./views/promptPanel.js";

const OTHER = "another client";
const OFFLINE = "Not connected to the server. Nothing was changed.";
const LOST = "The connection was lost before the server answered. Look at the list to see whether it was changed.";

export type AgentDefinitionsPort = {
  post(message: Record<string, unknown>): void;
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

type Draft = {
  readonly editing: string | undefined;
  /** Counts up when all values are replaced, so that the inputs are built again. */
  version: number;
  name: Field;
  displayName: Field;
  command: Field;
  args: Field[];
  env: { readonly key: Field; readonly value: Field }[];
  hiddenOptions: string[];
  protocol: AgentProtocol;
  scope: AgentScope;
  revisions: LayerRevisions;
  dirty: boolean;
  /** Another client changed the stored definition. */
  overtaken: boolean;
  saving: boolean;
  problem?: string;
  rejection?: Rejection;
  saved?: string;
};

type Removal = {
  readonly name: string;
  state:
    | { readonly at: "waiting"; readonly text: string }
    | { readonly at: "plan"; readonly plan: AgentRemovalPlan; readonly renewed: boolean }
    | { readonly at: "override"; readonly revision: string; readonly reveals: AgentRemovalPlan["reveals"] }
    | { readonly at: "rejected"; readonly rejection: Rejection }
    | { readonly at: "done"; readonly text: string };
};

export type AgentDefinitions = ReturnType<typeof createAgentDefinitions>;

export function createAgentDefinitions(port: AgentDefinitionsPort) {
  let facts: ConfigurationFacts | undefined;
  let asked = false;
  /** By the name of the edited agent; "" is the new one. */
  const drafts = new Map<string, Draft>();
  let removal: Removal | undefined;
  let fields = 0;

  function read(): void {
    if (!port.live()) return;
    asked = true;
    port.post({ command: "configuration/read" });
  }

  const entryOf = (name: string): ConfigurationEntry | undefined => facts?.entries.find(entry => entry.name === name);
  const field = (value: string): Field => ({ id: `field:${++fields}`, value, locked: value !== "" && cleanLine(value) !== value });
  const saving = (): Draft | undefined => [...drafts.values()].find(draft => draft.saving);

  function fill(draft: Pick<Draft, "version">, values: ManagementFormValues): void {
    Object.assign(draft, {
      displayName: field(values.displayName), command: field(values.command), args: values.args.map(field),
      env: Object.entries(values.env).map(([key, value]) => ({ key: field(key), value: field(value) })),
      hiddenOptions: values.hiddenOptions, protocol: values.protocol,
      version: draft.version + 1, dirty: false, overtaken: false, problem: undefined, rejection: undefined,
    });
  }

  const newDraft = (editing: string | undefined, scope: AgentScope, revisions: LayerRevisions): Draft => ({
    editing, version: 0, name: field(editing ?? ""), displayName: field(""), command: field(""), args: [], env: [], hiddenOptions: [],
    protocol: "v1", scope, revisions, dirty: false, overtaken: false, saving: false,
  });

  /** The form for an agent, or for a new one; what was typed before is kept. */
  function draftOf(name: string | undefined): Draft | undefined {
    const known = drafts.get(name ?? "");
    if (known !== undefined && known.saved === undefined) return known;
    if (name === undefined) {
      const draft = newDraft(undefined, "project", revisionsOf(undefined));
      drafts.set("", draft);
      return draft;
    }
    const entry = entryOf(name);
    const form = entry === undefined ? undefined : agentDefinitionToManagementForm(entry.agentDefinition);
    if (entry === undefined || form?.ok !== true) return undefined;
    const draft = newDraft(name, entry.scope, revisionsOf(entry));
    fill(draft, form.values);
    drafts.set(name, draft);
    return draft;
  }

  const envRows = (draft: Draft) => draft.env.map(row => ({ key: row.key.value, value: row.value.value }));

  function valuesOf(draft: Draft): ManagementFormValues {
    return {
      name: draft.name.value, displayName: draft.displayName.value, command: draft.command.value, args: draft.args.map(entry => entry.value),
      env: readEnvironment(envRows(draft)).env, protocol: draft.protocol, hiddenOptions: draft.hiddenOptions,
    };
  }

  function save(draft: Draft, revision: string | null = draft.revisions[draft.scope]): void {
    if (saving() !== undefined) return;
    const values = valuesOf(draft);
    draft.problem = formProblem(values, readEnvironment(envRows(draft)).error) ?? (port.live() ? undefined : OFFLINE);
    if (draft.problem !== undefined) return port.tell(cleanLine(draft.problem));
    draft.rejection = undefined;
    draft.saving = true;
    port.post(saveCommand(values, draft.scope, revision));
  }

  /** Give up the typed values for the stored ones. */
  function adopt(draft: Draft): void {
    const { rejection } = draft;
    const name = draft.editing ?? draft.name.value;
    const entry = entryOf(name);
    const definition = rejection === undefined ? entry?.agentDefinition : rejection.current;
    const form = definition === undefined || definition === null ? undefined : agentDefinitionToManagementForm(definition);
    if (form === undefined) { drafts.delete(draft.editing ?? ""); port.tell(COPY.gone); return; }
    if (!form.ok) { draft.rejection = undefined; draft.problem = `Refused: ${form.error}`; return port.tell(cleanLine(draft.problem)); }
    draft.revisions = rejection === undefined ? revisionsOf(entry) : adoptedRevisions(draft.revisions, rejection);
    draft.scope = rejection?.scope ?? entry?.scope ?? draft.scope;
    fill(draft, form.values);
  }

  function noteFacts(next: ConfigurationFacts): void {
    facts = next;
    for (const draft of drafts.values()) {
      if (draft.editing === undefined || draft.saving || draft.saved !== undefined) continue;
      const now = revisionsOf(entryOf(draft.editing));
      if (now.global === draft.revisions.global && now.project === draft.revisions.project) draft.overtaken = false;
      else if (draft.dirty || entryOf(draft.editing) === undefined) draft.overtaken = true;
      else adopt(draft);
    }
  }

  function finish(text: string): void {
    if (removal !== undefined) removal.state = { at: "done", text };
    port.tell(cleanLine(text));
    read();
  }

  const handlers: Readonly<Record<string, (message: Record<string, unknown>) => void>> = {
    "configuration/management": message => { if (message.projectId === port.projectId()) noteFacts(managementFacts(message)); },
    // It carries no environment values, so it only says that something changed.
    "configuration/effective": message => { if (asked && message.projectId === port.projectId()) read(); },
    "configuration/saved": message => {
      const draft = saving();
      const { text } = savedText(message, entryOf(String(message.name)));
      if (draft !== undefined) { draft.saving = false; draft.saved = text; }
      port.tell(cleanLine(text));
      read();
    },
    "configuration/rejected": message => {
      const refused = refusedText(message)?.text;
      const draft = message.operation === "remove" ? undefined : saving();
      if (draft !== undefined) {
        draft.saving = false;
        if (refused === undefined) draft.rejection = rejectionOf(message, OTHER, true);
        else { draft.problem = refused; port.tell(cleanLine(refused)); }
      } else if (removal !== undefined) {
        removal.state = refused === undefined ? { at: "rejected", rejection: rejectionOf(message, OTHER, false) } : { at: "done", text: refused };
      }
      read();
    },
    "configuration/removal-plan": message => showPlan(message, false),
    "configuration/removal-renewed": message => showPlan(message, true),
    "configuration/removal-refused": message => finish(COPY.notRemovable(String(message.name))),
    "configuration/removal-inert": () => finish(COPY.inert),
    "configuration/removal-complete": message => finish(removalCompleteText(message, port.nameOf).text),
    "configuration/removal-partial": message => finish(removalPartialText(message)),
    "configuration/removed": message => finish(overrideRemovedText(message, port.nameOf).text),
  };

  function showPlan(message: Record<string, unknown>, renewed: boolean): void {
    const plan = message.plan as AgentRemovalPlan | undefined;
    // The user may have gone on to another agent meanwhile.
    if (plan !== undefined && plan.name === removal?.name) removal.state = { at: "plan", plan, renewed };
  }

  function askRemoval(name: string, scope: AgentScope): Removal {
    const layers = entryOf(name)?.layers;
    const revision = layers?.project?.revision;
    const next: Removal = {
      name,
      state: !port.live() ? { at: "done", text: OFFLINE }
        : scope === "global" ? { at: "waiting", text: COPY.preparing }
          : revision === undefined ? { at: "done", text: COPY.notRemovable(name) }
            : { at: "override", revision, reveals: layers?.global === undefined ? "none" : "global" },
    };
    removal = next;
    if (next.state.at === "waiting") port.post({ command: "configuration/agent-remove-plan", name, scope: "global" });
    return next;
  }

  function sendRemoval(target: Removal, message: Record<string, unknown>): void {
    if (!port.live()) { target.state = { at: "done", text: OFFLINE }; return; }
    removal = target;
    target.state = { at: "waiting", text: COPY.removing };
    port.post(message);
  }

  return {
    frames: framesOf<{ t: string } & Record<string, unknown>>("early", message => { handlers[message.t]?.(message); port.changed(); }, Object.keys(handlers)),
    /** Reads them when nobody did yet. */
    facts(): ConfigurationFacts | undefined {
      if (!asked) read();
      return facts;
    },
    read, entryOf, draftOf, valuesOf, save, adopt, field, askRemoval, sendRemoval,
    hasDraft: (name: string | undefined): boolean => { const draft = drafts.get(name ?? ""); return draft?.dirty === true && draft.saved === undefined; },
    discard: (draft: Draft): void => { if (drafts.get(draft.editing ?? "") === draft) drafts.delete(draft.editing ?? ""); },
    projectName: port.nameOf,
    cancelPlan: (): void => { if (port.live()) port.post({ command: "configuration/agent-remove-cancel" }); },
    disconnected(): void {
      asked = false;
      const draft = saving();
      if (draft !== undefined) { draft.saving = false; draft.problem = LOST; }
      if (removal?.state.at === "waiting") removal.state = { at: "done", text: LOST };
    },
  };
}

export type AgentDefinitionsHost = { close(): void; newChat(): void };

const words = (text: string): PromptRow => ({ kind: "text", text });

/** The form for one agent; without a name for a new one. */
export function agentForm(agents: AgentDefinitions, theme: Theme, host: AgentDefinitionsHost, name?: string): Dialog {
  const opened = agents.draftOf(name);
  const title = name === undefined ? COPY.add : `Edit ${cleanLine(name)}`;
  const choice = (label: string, run: () => void): PromptRow => ({ kind: "choice", label, run });
  const close = choice("Close", host.close);
  if (opened === undefined) {
    return () => ({ key: "agent:missing", title, rows: [words("This terminal client cannot edit this definition. Use the web app."), close] });
  }
  const draft = opened;
  const touch = (): void => { draft.dirty = true; draft.problem = undefined; };
  const heading = (text: string): PromptRow => words(theme.bold(text));
  const input = (field: Field): PromptRow => field.locked
    ? words(`${literalText(field.value)} ${theme.dim("(holds characters that one line cannot show; change it in the web app)")}`)
    : { kind: "input", id: field.id, value: field.value, set: next => { if (next !== field.value) { field.value = next; touch(); } } };
  const option = <T extends string>(label: string, value: T, current: T, set: (value: T) => void): PromptRow =>
    ({ kind: "option", mark: value === current ? "(o)" : "( )", label, run: () => { set(value); touch(); } });

  return () => {
    const key = `agent:${draft.editing ?? ""}:${draft.version}`;
    if (draft.saved !== undefined) {
      return { key: `${key}:saved`, title, rows: [words(cleanLine(draft.saved)), close, choice("Start a new chat…", () => { host.close(); host.newChat(); })] };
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
        ...(draft.editing === undefined ? [heading("Name"), input(draft.name)] : []),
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
  const choice = (label: string, run: () => void): PromptRow => ({ kind: "choice", label, run });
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
          ? { command: "configuration/agent-remove-confirm", name }
          : removeOverrideCommand(name, state.revision))),
      ],
    };
  };
}

export function agentDefinitionsPage(agents: AgentDefinitions, theme: Theme, host: AgentDefinitionsHost): MenuPage {
  agents.read();

  function agentPage(name: string): MenuPage {
    const entry = (): ConfigurationEntry | undefined => agents.entryOf(name);
    return {
      title: cleanLine(name),
      empty: "This agent definition no longer exists.",
      note: () => (["global", "project"] as const).flatMap(scope => {
        const layer = entry()?.layers[scope];
        return layer === undefined ? [] : [`${SCOPE_LABELS[scope]}: ${cleanLine(definitionSummary(layer.agentDefinition))}.`];
      }).join(" "),
      entries: () => {
        const { global, project } = entry()?.layers ?? {};
        if (global === undefined && project === undefined) return [];
        return [
          { id: "edit", label: agents.hasDraft(name) ? "Go on editing…" : "Edit…", ask: () => agentForm(agents, theme, host, name) },
          ...(project === undefined ? [] : [{ id: "remove-project", label: "Remove from this project…", ask: () => removalDialog(agents, host, name, "project") }]),
          ...(global === undefined ? [] : [{ id: "remove-global", label: "Remove for all projects…", ask: () => removalDialog(agents, host, name, "global") }]),
        ];
      },
    };
  }

  return {
    title: COPY.title,
    note: () => {
      const facts = agents.facts();
      const notice = storeNotice(facts);
      return facts === undefined ? COPY.loading : notice !== undefined ? cleanLine(notice.text) : facts.entries.length === 0 ? COPY.empty : SCOPE_HINT;
    },
    entries: () => [
      { id: "add", label: agents.hasDraft(undefined) ? `${COPY.add}: go on…` : `${COPY.add}…`, ask: () => agentForm(agents, theme, host) },
      ...(agents.facts()?.entries ?? []).map((entry): MenuEntry => ({
        id: `agent:${entry.name}`, label: cleanLine(entry.agentDefinition.displayName ?? "") || cleanLine(entry.name), mark: SCOPE_LABELS[entry.scope],
        detail: cleanLine(definitionSummary(entry.agentDefinition)), open: () => agentPage(entry.name),
      })),
    ],
  };
}
