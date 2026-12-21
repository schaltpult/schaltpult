// Q-8: the setup views (welcome launcher, consent card, add/edit agent form)
// out of chatMount.ts. The moved bodies are the pre-split text; the mount-scope
// state they read and write is the shared `ctx.viewState` record (N-2).

import type { HostMessage } from "../wire/protocol.js";
import type { AgentLiteralFormValues } from "../discovery/agentConfig.js";
import type { AgentProtocol } from "../domain/agentProtocol.js";
import type { InteractionCapabilities } from "./interactionForms.js";
import type { ChatShell } from "./chatShell.js";
import type { ChatViewState } from "./chatViewState.js";
import { createArgumentListEditor } from "./argumentList.js";
import { icon } from "./icons.js";
import { h } from "./dom.js";

/** What the setup views read from the mount. */
export type SetupViewsCtx = {
  viewState: ChatViewState;
  capabilities: InteractionCapabilities;
  chatShell: ChatShell;
  byId(id: string): HTMLElement | null;
  emit(command: string, extra?: Record<string, unknown>): void;
  /** The teardown the welcome launcher and the add form open with. */
  teardownChatSurface(): void;
};

export type SetupViews = {
  renderWelcome(
    catalog: { name: string; displayName: string }[],
    recentAgent?: string | null,
    prefill?: { agentName: string | null; cwdDir: string | null; returnChatId: string | null },
  ): void;
  renderConsent(m: Extract<HostMessage, { t: "view" }> & { view: "consent" }): void;
  renderAddForm(m: Extract<HostMessage, { t: "view" }> & { view: "add-form" }): void;
};

const LAUNCHER_HINT = "Runs locally in the selected folder; first use asks for approval.";

/** Locked consent argv copy — `{n}` is the argument count. */
const CONSENT_ARGV_SUMMARY = "Show launch arguments ({n})";
const CONSENT_ARGV_CAPTION = "Consent covers this exact command and these arguments.";
const CONSENT_ARGV_EMPTY = "No arguments";
/** An absent/malformed `args` field is not the zero-argument case —
 * the summary drops the count and the body states the gap neutrally. */
const CONSENT_ARGV_SUMMARY_UNCOUNTED = "Show launch arguments";
const CONSENT_ARGV_UNAVAILABLE = "Arguments unavailable";

export function createSetupViews(ctx: SetupViewsCtx): SetupViews {
function renderWelcome(
  catalog: { name: string; displayName: string }[],
  recentAgent?: string | null,
  prefill?: { agentName: string | null; cwdDir: string | null; returnChatId: string | null },
): void {
  const app = ctx.byId("app")!;
  ctx.teardownChatSurface();
  // 06.1 BRIEF step 4: compact bottom-anchored launcher —
  // heading directly above it, everything else is flexible breathing room.
  const content = h("div", "welcome-content");
  const heading = h("div", "welcome-heading");
  heading.textContent = "Start a conversation";
  content.appendChild(heading);
  if (catalog.length === 0) {
    const empty = h("div", "empty");
    empty.textContent = "No agents configured. Add agent definitions under `schaltpult.agents` in Settings.";
    // Explicit empty state + a direct configuration action — never a
    // blank panel or an empty selector.
    const add = h("button", "btn-secondary");
    add.textContent = "Add agent…";
    add.addEventListener("click", () => ctx.emit("welcome/add-agent"));
    content.append(empty, add);
    app.appendChild(content);
    return;
  }
  const hint = h("div", "welcome-hint");
  hint.textContent = LAUNCHER_HINT;
  content.appendChild(hint);
  const launcher = h("div", "welcome-launcher");
  const label = h("label");
  const cap = h("span");
  cap.textContent = "Agent";
  const select = h("select");
  select.dataset.role = "welcome-agent";
  select.setAttribute("aria-label", "Agent");
  for (const entry of catalog) {
    const opt = h("option");
    opt.value = entry.name; // Option value + textContent only
    opt.textContent = entry.displayName;
    select.appendChild(opt);
  }
  // Launcher prefill (the current/named conversation) wins, then
  // the host-computed most-recent agent for this cwd, else the first entry.
  const preselected = prefill?.agentName ?? (catalog.some((e) => e.name === recentAgent) ? recentAgent! : null);
  select.value = preselected !== null && catalog.some((e) => e.name === preselected) ? preselected : catalog[0].name;
  if (prefill !== undefined) {
    // Show the selected directory before starting, with a way to
    // change it, and a return/cancel path back to the previous conversation.
    const dirLabel = h("label");
    const dirCap = h("span");
    dirCap.textContent = "Working directory";
    const dirValue = h("div");
    dirValue.dataset.role = "welcome-cwd";
    dirValue.textContent = prefill.cwdDir ?? "Chosen when starting";
    dirLabel.append(dirCap, dirValue);
    const changeFolder = h("button", "btn-secondary");
    changeFolder.textContent = "Change folder…";
    changeFolder.addEventListener("click", () => ctx.emit("welcome/change-folder"));
    content.append(dirLabel, changeFolder);
  }
  label.append(cap, select);
  const start = h("button", "btn-primary");
  start.textContent = "Start conversation";
  start.addEventListener("click", () => {
    const cwdDir = prefill?.cwdDir;
    ctx.emit("welcome/click", { name: select.value, ...(cwdDir != null ? { cwdDir } : {}) });
  });
  let back: HTMLElement | undefined;
  if (prefill?.returnChatId != null) {
    back = h("button", "btn-secondary");
    back.textContent = "Return to conversation";
    back.addEventListener("click", () => ctx.emit("welcome/launcher-cancel"));
  }
  launcher.append(label, start);
  if (back !== undefined) launcher.append(back);
  content.appendChild(launcher);
  app.appendChild(content);
}

function renderConsent(m: Extract<HostMessage, { t: "view" }> & { view: "consent" }): void {
  // The consent screen's `[data-role='timeline']` holds only the approval card, so
  // it is not a transcript scroll region and must never host the return
  // control (a affordance on a safety-critical surface).
  ctx.chatShell.mount(m.chatId, null, null, undefined, undefined, undefined, false);
  const refreshed = ctx.capabilities.presentation === "refreshed";
  const timeline = ctx.byId("timeline")!;
  const card = h("div", "consent");

  // The refreshed card names the agent the user chose; the native
  // mount keeps its shipped `display (key)` title.
  let title: HTMLElement;
  if (refreshed) {
    title = h("h3", "consent-title");
    const display = m.displayName.trim() === "" ? m.agentName : m.displayName;
    title.textContent = `Run ${display}?`;
  } else {
    title = h("div");
    title.textContent = `Run "${m.displayName}" (${m.agentName})?`;
  }
  const cmd = h("div", "cwd");
  cmd.textContent = `command: ${m.command}`;
  const dirLine = typeof m.cwd === "string" && m.cwd.length > 0 ? h("div", "cwd") : null;
  if (dirLine !== null) dirLine.textContent = `working directory: ${m.cwd}`;
  const envNames = Array.isArray(m.envKeys) ? m.envKeys.filter((name) => typeof name === "string") : [];
  const envLine = envNames.length > 0 ? h("div", "cwd") : null;
  if (envLine !== null) envLine.textContent = `environment: ${envNames.join(", ")}`;
  const warn = h("div", refreshed ? "consent-warning" : undefined);
  warn.textContent = m.localCodeWarning;
  if (refreshed) {
    // One centred card — icon and heading, the risk sentence, then
    // the literal command/cwd in a muted details block (mono on both paths).
    card.dataset.presentation = "refreshed";
    const head = h("div", "consent-head");
    const slot = h("span", "consent-icon");
    slot.setAttribute("aria-hidden", "true");
    slot.append(icon("triangle-alert", 20));
    head.append(slot, title);
    const facts = h("div", "consent-facts");
    facts.append(cmd, ...(dirLine !== null ? [dirLine] : []), ...(envLine !== null ? [envLine] : []));
    card.append(head, warn, facts);
  } else {
    card.append(title, cmd, ...(dirLine !== null ? [dirLine] : []), ...(envLine !== null ? [envLine] : []), warn);
  }
  if (m.npxNote !== null) {
    const note = h("div");
    note.textContent = m.npxNote;
    card.appendChild(note);
  }

  // A: collapsed native disclosure of the exact authorized argv.
  // Values enter the DOM only as textContent; `open` is never set.
  // A missing field must never read as "nothing to authorise".
  const args: string[] | null = Array.isArray(m.args) ? m.args : null;
  const disclosure = h("details", "consent-argv");
  const summary = h("summary");
  summary.textContent = args === null
    ? CONSENT_ARGV_SUMMARY_UNCOUNTED
    : CONSENT_ARGV_SUMMARY.replace("{n}", String(args.length));
  // A chevron replaces the native ▶ marker; the summary's text is unchanged.
  const chevron = h("span", "consent-argv-chevron");
  chevron.setAttribute("aria-hidden", "true");
  chevron.append(icon("chevron-right", 14));
  summary.prepend(chevron);
  const caption = h("div", "consent-argv-caption");
  caption.textContent = CONSENT_ARGV_CAPTION;
  const list = h("pre", "consent-argv-list");
  if (args === null) {
    list.textContent = CONSENT_ARGV_UNAVAILABLE;
  } else if (args.length > 0) {
    list.setAttribute("tabindex", "0");
    args.forEach((value, i) => {
      const line = h("span", "argv-line");
      const index = h("span", "argv-index");
      index.textContent = `${i + 1}.`;
      const valueSpan = h("span", "argv-value");
      valueSpan.textContent = value;
      line.append(index, valueSpan);
      list.appendChild(line);
    });
  } else {
    list.textContent = CONSENT_ARGV_EMPTY;
  }
  disclosure.append(summary, caption, list);
  card.appendChild(disclosure);

  const actions = h("div", "btn-row");
  const accept = h("button", "btn-primary");
  accept.textContent = "Accept";
  accept.addEventListener("click", () => ctx.emit("consent/accept", { chatId: m.chatId }));
  const decline = h("button", "btn-secondary");
  decline.textContent = "Decline";
  decline.addEventListener("click", () => ctx.emit("consent/decline", { chatId: m.chatId }));
  actions.append(accept, decline);
  card.appendChild(actions);
  // Consent owns the surface until it is answered — no composer
  // under a card that must be read first. This shell is keyed by the pending consent,
  // not by the chat Accept creates, so text typed here would be lost.
  if (ctx.viewState.compose.handle !== null) {
    ctx.viewState.compose.handle.root.hidden = true;
    if (ctx.viewState.compose.handle.keyHint !== null) ctx.viewState.compose.handle.keyHint.hidden = true;
  }
  timeline.appendChild(card); // Inline pinned card above the composer
}

/** The add-agent form, doubling as the edit form when the host
 * sends `editing` (copy only — the host owns all state and validates). */
function renderAddForm(m: Extract<HostMessage, { t: "view" }> & { view: "add-form" }): void {
  const app = ctx.byId("app")!;
  // Save-failure focus retention: the re-pushed form restores the focused
  // control by id or data-role (`byId` resolves both) after the full re-render.
  const focused = (document as { activeElement?: { id?: string; dataset?: { role?: string } } }).activeElement;
  const prevFocusId = focused?.id || focused?.dataset?.role || "";
  ctx.teardownChatSurface();
  const literal = m.literalValues;
  const scalars = literal !== undefined
    ? { name: literal.name, displayName: literal.displayName, command: literal.command }
    : m.prefill ?? { name: "", displayName: "", command: "" };
  const errors = m.errors ?? {};
  const editing = m.editing;

  const title = h("div");
  title.textContent = editing !== undefined ? "Edit agent" : "Add an agent";
  app.appendChild(title);

  const fields: { key: "name" | "displayName" | "command"; label: string; placeholder: string }[] = [
    { key: "name", label: "Name (settings key)", placeholder: "my-agent" },
    { key: "displayName", label: "Display name (optional)", placeholder: "My Agent" },
    { key: "command", label: "Command", placeholder: "npx" },
  ];
  const inputs: Partial<Record<"name" | "displayName" | "command", HTMLInputElement>> = {};
  for (const f of fields) {
    const label = h("label", "row");
    const caption = h("div");
    caption.textContent = f.label;
    const input = h("input");
    input.value = scalars[f.key];
    input.placeholder = f.placeholder;
    inputs[f.key] = input;
    label.append(caption, input);
    const err = errors[f.key];
    if (err !== undefined) {
      const errEl = h("div", "cwd");
      errEl.textContent = err;
      label.appendChild(errEl); // inline error, values kept
    }
    app.appendChild(label);
  }

  // ACP protocol: stored as `protocol` on the agent definition. Edit mode shows
  // the stored value; new agents default to v1 (the host validates on submit).
  const protocolRow = h("label", "row");
  const protocolCaption = h("div");
  protocolCaption.textContent = "ACP protocol";
  const protocolSelect = h("select");
  protocolSelect.dataset.role = "agent-form-protocol";
  for (const [value, text] of [["v1", "ACP v1"], ["v2", "ACP v2"], ["auto", "Auto"]] as const) {
    const option = h("option");
    option.value = value;
    option.textContent = text;
    protocolSelect.appendChild(option);
  }
  protocolSelect.value = literal?.protocol ?? m.prefill?.protocol ?? "v1";
  const protocolHint = h("div", "cwd");
  protocolHint.textContent = "Auto tries ACP v2 and reconnects with ACP v1 when the agent only speaks v1.";
  protocolRow.append(protocolCaption, protocolSelect, protocolHint);
  app.appendChild(protocolRow);

  // Literal argument list — one multiline box per argv entry, exact data.
  const argsCaption = h("label", "row");
  const argsCaptionText = h("div");
  argsCaptionText.textContent = "Arguments";
  argsCaption.appendChild(argsCaptionText);
  app.appendChild(argsCaption);
  const argsHost = h("div");
  argsCaption.appendChild(argsHost);
  const editor = createArgumentListEditor();
  editor.mount(argsHost);
  const inboundArgs = literal !== undefined ? literal.args : m.prefillArgs;
  const malformed =
    // Malformed inbound vector: reject — never guess rows from junk.
    inboundArgs !== undefined &&
    (!Array.isArray(inboundArgs) || inboundArgs.some((a) => typeof a !== "string"));
  editor.update(malformed ? [] : ((inboundArgs as string[] | undefined) ?? []));
  const argsError = errors.args;
  if (malformed) {
    const errEl = h("div", "cwd");
    errEl.textContent = "The stored arguments cannot be shown — edit schaltpult.agents in Settings.";
    argsCaption.appendChild(errEl);
  }
  if (!malformed && argsError !== undefined) {
    const errEl = h("div", "cwd");
    errEl.textContent = argsError;
    argsCaption.appendChild(errEl); // inline error, rows kept
  }

  if (m.overrideConfirm !== undefined) {
    const card = h("div", "consent");
    const text = h("div");
    text.textContent = `An agent named "${m.overrideConfirm.name}" already exists. Saving overrides the existing agent definition.`;
    const actions = h("div", "btn-row");
    const accept = h("button", "btn-primary");
    accept.textContent = "Override & save";
    accept.addEventListener("click", () => ctx.emit("agent-form/override-accept"));
    const cancel = h("button", "btn-secondary");
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => {
      ctx.emit("agent-form/submit-argv", { values: formValues() }); // back to plain validation feedback
    });
    actions.append(accept, cancel);
    card.append(text, actions);
    app.appendChild(card);
  }

  const actions = h("div", "btn-row");
  const back = h("button", "btn-secondary");
  back.textContent = "← Back";
  back.addEventListener("click", () => ctx.emit("agent-form/back"));
  const save = h("button", "btn-primary");
  save.dataset.role = "agent-form-save";
  save.textContent = "Save";
  save.addEventListener("click", () => {
    save.disabled = true; // duplicate-save guard while the host owns the write
    save.textContent = "Saving…";
    ctx.emit("agent-form/submit-argv", { values: formValues() });
  });
  actions.append(back, save);
  app.appendChild(actions);

  function formValues(): AgentLiteralFormValues {
    return {
      name: inputs.name!.value,
      displayName: inputs.displayName!.value,
      command: inputs.command!.value,
      args: editor.read(),
      protocol: protocolSelect.value as AgentProtocol,
    };
  }
  if (prevFocusId !== "") {
    const again = ctx.byId(prevFocusId);
    again?.focus();
  }
}

return { renderWelcome, renderConsent, renderAddForm };
}
