// Which question stands above the message box, in words and answers. One at a
// time: what blocks the chat comes first, then the agent's questions in the
// order they were asked.

import type { PartialFormValue } from "../application/partialForms.js";
import type { PendingElicitationCard, PendingPermissionCard } from "../client/chatModel.js";
import { isLivePhase } from "../client/chatModel.js";
import { authChoices, authGuidance, authHeadline, authManualGuidance } from "../presentation/authChoices.js";
import { reviewLine, unsupportedFieldsText, urlWarningText } from "../presentation/elicitationCopy.js";
import {
  CONFLICT_APPEND, CONFLICT_CANCEL, CONFLICT_REPLACE, DISCARD_LABEL, DISCARD_PROMPT,
  MEANING_FAILED, MEANING_UNCERTAIN, OUTCOME_FAILED, OUTCOME_UNCERTAIN, PREVIEW_NO_TEXT,
} from "../presentation/failedWorkCopy.js";
import { messageText } from "../messages/catalog.js";
import { initialFormValues, isTwoStepForm, pageAnswered, questionPages, validateFormAnswer } from "../presentation/elicitationForm.js";
import { PERMISSION_RULE_COPY } from "../presentation/permissionRulesView.js";
import type { PromptChoice } from "../presentation/promptChoice.js";
import {
  recoveryChoices, recoveryConsequences, recoveryCopy, RESTART_DETAIL, restartCopy,
  STALLED_DETAIL, STALLED_RESTART_DETAIL, stalledCopy,
} from "../presentation/recoveryCopy.js";
import type { ElicitationFieldView } from "../wire/protocol.js";
import type { StopDecision, TuiClient } from "./client.js";
import { cleanLine, cleanText, literalText } from "./sanitize.js";
import { terminalLink } from "./terminalLink.js";
import type { Theme } from "./theme.js";
import type { PromptModel, PromptRow } from "./views/promptPanel.js";

type FormState = {
  values: Record<string, PartialFormValue>;
  errors: Readonly<Record<string, string>>;
  review: boolean;
  /** Of a form with several questions. */
  page: number;
  /** Number fields as typed: "1." is not a number yet. */
  typed: Map<string, string>;
};

export type Prompts = {
  current(): PromptModel | undefined;
  /** Questions the agent still waits for in this chat. */
  waiting(): number;
  /** All were answered here, but the server has not said so yet. */
  answered(): boolean;
};

/** Stopping would lose something. It is a window of its own, because it can be
 * about a chat that is not on the screen, or come while none is. */
export function stopQuestion(client: Pick<TuiClient, "feed" | "cards" | "answerStop">, decision: StopDecision): PromptModel {
  const { chatId, consequences } = decision;
  const title = chatId === client.feed.model.session.currentChatId ? undefined : client.cards().find(card => card.chatId === chatId)?.title;
  return {
    key: `stop:${chatId}`,
    title: `Stop ${title === undefined ? "this conversation" : cleanLine(title)}?`,
    rows: [
      ...consequences.map((line): PromptRow => ({ kind: "text", text: `- ${cleanLine(line)}` })),
      { kind: "choice", label: "Keep it", run: () => client.answerStop(false) },
      { kind: "choice", label: "Stop and close", run: () => client.answerStop(true) },
    ],
  };
}

export function createPrompts(client: TuiClient, theme: Theme): Prompts {
  const { feed } = client;
  const forms = new Map<string, FormState>();
  /** Answered here; the host's next push removes them. */
  const answered = new Set<string>();

  const text = (value: string): PromptRow => ({ kind: "text", text: value });
  const heading = (value: string): PromptRow => text(theme.bold(value));
  const send = (choice: PromptChoice): PromptRow => ({
    kind: "choice", label: cleanLine(choice.label), run: () => client.command(choice.command, choice.extra),
  });
  const choice = (label: string, run: () => void): PromptRow => ({ kind: "choice", label, run });

  // --- Start, stop, sign-in, recovery ----------------------------------------

  function consent(): PromptModel | undefined {
    const view = feed.prompts.consent;
    if (view === undefined) return undefined;
    return {
      key: `consent:${view.chatId}`,
      title: `Start ${cleanLine(view.displayName)}?`,
      rows: [
        text(theme.warning(cleanText(view.localCodeWarning))),
        ...(view.npxNote === null ? [] : [text(cleanText(view.npxNote))]),
        heading("Command"), text(literalText(view.command)),
        heading(view.args.length === 0 ? "No arguments" : `Arguments (${view.args.length}), one per line`),
        ...view.args.map((argument, index) => text(`${index + 1}. ${argument === "" ? "(empty)" : literalText(argument)}`)),
        ...(view.envKeys.length === 0 ? [] : [heading("Environment variables it sets (values are not shown)"), text(view.envKeys.map(literalText).join(", "))]),
        ...(view.cwd ? [heading("Directory"), text(literalText(view.cwd))] : []),
        send({ label: "Allow and start", command: "consent/accept" }),
        send({ label: "Do not start", command: "consent/decline" }),
      ],
    };
  }

  function closing(): PromptModel | undefined {
    const close = feed.prompts.close;
    if (close === undefined) return undefined;
    const answer = (command: "chat/close-keep" | "chat/close-stop") => () => { feed.prompts.close = undefined; client.command(command); };
    return {
      key: "close", title: "Close this chat?",
      rows: [
        text(cleanText(close.text ?? "This chat has a running turn or an unsent draft.")),
        choice("Keep chat", answer("chat/close-keep")),
        choice("Stop & close", answer("chat/close-stop")),
      ],
    };
  }

  function auth(): PromptModel | undefined {
    const card = feed.prompts.auth;
    if (card === undefined) return undefined;
    const guidance = authGuidance(card, "This client");
    const { picks, actions } = authChoices(card);
    const manual = card.state === "agent-running" ? [] : card.manualMethods ?? [];
    return {
      key: `auth:${card.state}:${card.failure ?? ""}`,
      title: cleanLine(authHeadline(card)),
      rows: [
        ...(guidance === undefined ? [] : [text(guidance)]),
        ...manual.flatMap(method => [
          heading(cleanLine(method.name)),
          ...(method.description === undefined ? [] : [text(cleanText(method.description))]),
          text(authManualGuidance("This client")),
          ...(method.copyText !== undefined
            ? [text(literalText(method.copyText))]
            : [
              ...(method.executable === undefined ? [] : [text(literalText(method.executable))]),
              ...(method.args ?? []).map(argument => text(`  ${literalText(argument)}`)),
              ...(method.cwd === undefined ? [] : [text(`Directory: ${literalText(method.cwd)}`)]),
            ]),
        ]),
        ...[...picks, ...actions].map(send),
      ],
    };
  }

  function recovery(): PromptModel | undefined {
    const { session, recovery: facts } = feed.model;
    const card = facts.recoveryCard;
    if (card !== null) {
      return {
        key: `recovery:${card.kind}:${card.confirmNewSession === true}`,
        title: card.confirmNewSession === true ? "Start a new session?" : "This chat needs a decision",
        rows: [
          text(cleanText(recoveryCopy(card))),
          ...recoveryConsequences(card).map(line => text(cleanText(line))),
          ...recoveryChoices(card).map(send),
        ],
      };
    }
    if (!isLivePhase(session.turnPhase)) return undefined;
    if (facts.restartState !== null) {
      return {
        key: "restart", title: "Restart the agent?",
        rows: [
          text(cleanText(restartCopy(facts.restartState))), text(RESTART_DETAIL),
          send({ label: "Keep waiting", command: "recovery/restart-cancel" }),
          send({ label: "Restart now", command: "recovery/restart-confirm" }),
        ],
      };
    }
    return undefined;
  }

  function stalled(): PromptModel | undefined {
    const { session, recovery: { stalledHealth: health } } = feed.model;
    if (health === null || health.dismissed || !isLivePhase(session.turnPhase)) return undefined;
    const turn = session.turnIdentity ?? {};
    return {
      key: "stalled", title: "No activity",
      rows: [
        text(stalledCopy(health)), text(STALLED_DETAIL), text(STALLED_RESTART_DETAIL),
        send({ label: "Keep waiting", command: "chat/dismiss-health", extra: turn }),
        send({ label: "Cancel turn", command: "chat/cancel-turn", extra: turn }),
        send({ label: "Restart…", command: "recovery/restart-request" }),
      ],
    };
  }

  function unsent(): PromptModel | undefined {
    const row = client.unsent()[0];
    if (row === undefined) return undefined;
    const position = row.count > 1 ? ` (${row.sequence} of ${row.count})` : "";
    return {
      key: `unsent:${row.actionId}`, title: "A message was not sent",
      rows: [
        text(`Not sent in ${cleanLine(row.title)}${position}.`),
        choice("Put it back in the message box", () => client.restoreUnsent(row)),
      ],
    };
  }

  let discarding: string | undefined;
  function failed(): PromptModel | undefined {
    const message = client.failed.first();
    if (message === undefined) return undefined;
    const { row, count, canRetry, busy, conflict } = message;
    const { itemId } = row;
    const files = row.attachments.length === 0 ? [] : [text(`Files: ${row.attachments.map(file => cleanLine(file.name)).join(", ")}`)];
    const rows: PromptRow[] = [
      text(cleanText(row.text) || PREVIEW_NO_TEXT), ...files,
      ...(row.reason === undefined ? [] : [text(theme.dim(`Reason: ${cleanLine(row.reason)}`))]),
      text(row.outcome === "uncertain" ? MEANING_UNCERTAIN : MEANING_FAILED),
      ...(row.bytesUnavailable === true ? [text(messageText("attachment.bytes-unavailable"))] : []),
    ];
    const title = `${row.outcome === "uncertain" ? OUTCOME_UNCERTAIN : OUTCOME_FAILED}${count > 1 ? ` (${count - 1} more after this)` : ""}`;
    if (busy) return { key: `failed:${itemId}:busy`, title, rows: [...rows, text("Waiting for the server…")] };
    if (conflict) {
      return {
        key: `failed:${itemId}:conflict`, title: "The message box has a text of its own",
        rows: [
          ...rows,
          choice(CONFLICT_APPEND, () => client.failed.recover(itemId, "append")),
          choice(CONFLICT_REPLACE, () => client.failed.recover(itemId, "replace")),
          choice(CONFLICT_CANCEL, () => client.failed.forgetConflict()),
        ],
      };
    }
    if (discarding === itemId) {
      return {
        key: `failed:${itemId}:discard`, title: DISCARD_PROMPT,
        rows: [
          ...rows,
          choice("Keep", () => { discarding = undefined; }),
          choice(DISCARD_LABEL, () => client.failed.discard(itemId)),
        ],
      };
    }
    return {
      key: `failed:${itemId}`, title,
      rows: [
        ...rows,
        choice("Put it back in the message box", () => client.failed.recover(itemId)),
        ...(canRetry ? [choice("Send it again", () => client.failed.retry(itemId))] : []),
        choice(`${DISCARD_LABEL}…`, () => { discarding = itemId; }),
      ],
    };
  }

  function crashed(): PromptModel | undefined {
    const { session } = feed.model;
    if (!session.crashed || !session.crashSeen) return undefined;
    return {
      key: "crashed", title: "The agent stopped unexpectedly",
      rows: [text("The chat is kept. Its last messages say why."), send({ label: "Reconnect", command: "chat/reconnect" })],
    };
  }

  // --- The agent's questions -------------------------------------------------

  const fromChild = (card: { childId?: string }): PromptRow[] =>
    card.childId === undefined ? [] : [text(theme.dim("Asked by a subagent."))];

  /** The card whose rule is shown in full now. */
  let showingRule: string | undefined;

  function permission(card: PendingPermissionCard): PromptModel {
    const { rule } = card;
    // Another key: the panel guards the new question against a quick Enter.
    if (rule !== undefined && showingRule === card.interactionId) {
      return {
        key: `permission:${card.interactionId}:rule`, title: PERMISSION_RULE_COPY.ask,
        rows: [
          heading(literalText(rule.title)),
          ...rule.lines.map(line => text(literalText(line))),
          text(theme.dim(`${PERMISSION_RULE_COPY.help} ${PERMISSION_RULE_COPY.trust}`)),
          choice(PERMISSION_RULE_COPY.back, () => { showingRule = undefined; }),
          choice(PERMISSION_RULE_COPY.save, () => {
            showingRule = undefined;
            answered.add(card.interactionId);
            client.command("chat/permission-answer", { interactionId: card.interactionId, optionId: rule.optionId, remember: true });
          }),
        ],
      };
    }
    return {
      key: `permission:${card.interactionId}`,
      title: "The agent asks for permission",
      rows: [
        ...fromChild(card),
        text(theme.bold(literalText(card.title))),
        ...(card.toolKind === "" ? [] : [text(`Kind: ${literalText(card.toolKind)}`)]),
        ...card.locations.map(place => text(`File: ${literalText(place.path)}${place.line === undefined ? "" : `:${place.line}`}`)),
        ...(card.rawInput === "" ? [] : [text(literalText(card.rawInput))]),
        ...(card.options.length === 0 ? [text("The agent gave no answers to choose from.")] : []),
        ...card.options.map(option => choice(literalText(option.name), () => {
          answered.add(card.interactionId);
          client.command("chat/permission-answer", { interactionId: card.interactionId, optionId: option.optionId });
        })),
        ...(rule === undefined ? [] : [choice(PERMISSION_RULE_COPY.offer, () => { showingRule = card.interactionId; })]),
      ],
    };
  }

  function answer(card: PendingElicitationCard, action: "accept" | "decline" | "cancel", content?: Record<string, unknown>): void {
    answered.add(card.interactionId);
    client.command("chat/elicitation-answer", { interactionId: card.interactionId, action, ...(content === undefined ? {} : { content }) });
  }

  function refusals(card: PendingElicitationCard): PromptRow[] {
    return [choice("Decline", () => answer(card, "decline")), choice("Cancel", () => answer(card, "cancel"))];
  }

  function elicitation(card: PendingElicitationCard): PromptModel {
    const key = `elicitation:${card.interactionId}`;
    const message = [...fromChild(card), ...(card.message === "" ? [] : [text(cleanText(card.message))])];
    if (card.mode === "url") return link(card, key, message);
    if (card.mode !== "form" && card.fields === undefined) {
      return {
        key, title: "The agent asks", rows: [
          text(`This agent asked an unsupported question type (${cleanLine(card.mode)}).`),
          choice("Cancel", () => answer(card, "cancel")),
        ],
      };
    }
    if (card.unconstructable !== undefined) {
      return {
        key, title: "The agent asks", rows: [
          ...message,
          text(card.unconstructable === "malformed-schema"
            ? "This question's schema could not be read, so it cannot be answered."
            : "This question has no fields this client can display, so it cannot be answered."),
          ...refusals(card),
        ],
      };
    }
    return form(card, key, message);
  }

  function link(card: PendingElicitationCard, key: string, message: PromptRow[]): PromptModel {
    const failure = feed.model.interactions.urlOpenFailures[card.interactionId]?.reason;
    return {
      key, title: "The agent wants to open a website",
      rows: [
        ...message,
        text(card.urlOpenable === true ? terminalLink(literalText(card.url ?? ""), card.url ?? "") : literalText(card.url ?? "")),
        ...(card.urlHost === undefined ? [] : [text(`Site: ${theme.bold(literalText(card.urlHost))}`)]),
        ...(card.urlWarnings ?? []).map(code => text(theme.warning(urlWarningText(code)))),
        ...(failure === undefined ? [] : [text(theme.error(`The link was not opened: ${cleanLine(failure)}`))]),
        ...(card.urlOpenable === true
          ? [
            ...(client.canOpenBrowser ? [choice("Open in the browser", () => client.openLink(card.interactionId, "browser"))] : []),
            choice("I opened it myself", () => client.openLink(card.interactionId, "self")),
          ]
          : [text("Only http and https links can be opened.")]),
        ...refusals(card),
      ],
    };
  }

  function formState(card: PendingElicitationCard): FormState {
    let state = forms.get(card.interactionId);
    if (state === undefined) {
      const values = initialFormValues(card.fields ?? [], feed.model.interactions.partialForms[card.interactionId]);
      state = { values, errors: {}, review: false, page: 0, typed: new Map() };
      forms.set(card.interactionId, state);
    }
    return state;
  }

  function form(card: PendingElicitationCard, key: string, message: PromptRow[]): PromptModel {
    const fields = card.fields ?? [];
    const state = formState(card);
    const change = (field: ElicitationFieldView, value: PartialFormValue | undefined): void => {
      state.values[field.name] = value === undefined ? "" : value;
      client.command("chat/partial-form", { interactionId: card.interactionId, values: state.values, ...(card.childId === undefined ? {} : { childId: card.childId }) });
    };
    const accept = (): void => answer(card, "accept", Object.keys(state.values).length === 0 ? undefined : state.values);
    if (state.review) {
      return {
        key: `${key}:review`, title: "You are sending:",
        rows: [
          ...fields.flatMap(field => {
            const value = Object.hasOwn(state.values, field.name) ? state.values[field.name] : undefined;
            return value === undefined || value === "" ? [] : [text(cleanText(reviewLine(field, value)))];
          }),
          choice("Confirm", accept),
          choice("Back", () => { state.review = false; }),
        ],
      };
    }
    const unsupported = card.unsupportedRequired ?? [];
    const pages = unsupported.length > 0 ? undefined : questionPages(fields);
    const page = pages?.[state.page];
    const turn = (by: number): void => { state.page = Math.min(Math.max(state.page + by, 0), (pages?.length ?? 1) - 1); };
    const tabs = pages === undefined ? [] : [text(pages.map((entry, at) => {
      const wrong = entry.fields.some(field => Object.hasOwn(state.errors, field.name));
      const mark = wrong ? "!" : pageAnswered(entry, state.values) ? "✓" : entry.fields[0]!.required ? "*" : "";
      const label = `${cleanLine(entry.label)}${mark === "" ? "" : ` ${mark}`}`;
      return at === state.page ? theme.bold(theme.accent(`[${label}]`)) : wrong ? theme.error(label) : theme.dim(label);
    }).join("  "))];
    const submit = (): void => {
      const result = validateFormAnswer(fields, card.required ?? [], state.values);
      state.errors = result.ok ? {} : result.errors;
      if (!result.ok) {
        const wrong = pages?.findIndex(page => page.fields.some(field => Object.hasOwn(result.errors, field.name))) ?? -1;
        if (wrong !== -1) state.page = wrong;
        return;
      }
      if (isTwoStepForm(fields)) state.review = true;
      else accept();
    };
    return {
      key, title: pages === undefined ? "The agent asks" : `The agent asks: question ${state.page + 1} of ${pages.length}`,
      ...(pages === undefined ? {} : { pages: { at: state.page, turn } }),
      rows: [
        ...message,
        ...(unsupported.length > 0 ? [text(theme.warning(cleanLine(unsupportedFieldsText(unsupported))))] : [...tabs, ...(page?.fields ?? fields).flatMap(field => fieldRows(field, state, change))]),
        ...(pages !== undefined && state.page < pages.length - 1 ? [choice("Next question", () => turn(1))] : []),
        ...(unsupported.length > 0 ? [] : [choice(isTwoStepForm(fields) ? "Review" : "Send", submit)]),
        ...refusals(card),
      ],
    };
  }

  function fieldRows(field: ElicitationFieldView, state: FormState, change: (field: ElicitationFieldView, value: PartialFormValue | undefined) => void): PromptRow[] {
    const name = `${cleanLine(field.label)}${field.required ? " *" : ""}`;
    const help = field.help === undefined ? [] : [text(cleanText(field.help))];
    const problem = state.errors[field.name];
    const errors = problem === undefined ? [] : [text(theme.error(cleanLine(problem)))];
    const value = Object.hasOwn(state.values, field.name) ? state.values[field.name] : undefined;
    if (field.control === "checkbox") {
      return [{ kind: "option", mark: value === true ? "[x]" : "[ ]", label: name, run: () => change(field, value !== true) }, ...help, ...errors];
    }
    if (field.control === "select" || field.control === "multi") {
      const several = field.control === "multi";
      const chosen = Array.isArray(value) ? value as string[] : [];
      const options = field.options ?? [];
      const hidden = (field.optionsTotal ?? options.length) - options.length;
      return [
        heading(name), ...help,
        ...options.map((option): PromptRow => {
          const on = several ? chosen.includes(option.value) : value === option.value;
          return {
            kind: "option",
            mark: several ? on ? "[x]" : "[ ]" : on ? "(o)" : "( )",
            label: `${cleanLine(option.label)}${option.description === undefined ? "" : theme.dim(` ${cleanLine(option.description)}`)}`,
            run: () => change(field, several ? on ? chosen.filter(entry => entry !== option.value) : [...chosen, option.value] : option.value),
          };
        }),
        ...(hidden > 0 ? [text(`Showing the first ${options.length} of ${options.length + hidden} options.`)] : []),
        ...errors,
      ];
    }
    return [
      heading(name), ...help,
      {
        kind: "input", id: field.name,
        value: cleanLine(state.typed.get(field.name) ?? (value === undefined ? "" : String(value))),
        set: typed => {
          state.typed.set(field.name, typed);
          // Not a number: keep the text as the value, so that Send refuses it.
          const number = typed.trim() === "" ? NaN : Number(typed);
          change(field, field.control !== "number" ? typed : typed.trim() === "" ? "" : Number.isNaN(number) ? typed : number);
        },
      },
      ...errors,
    ];
  }

  function pending(): (PendingPermissionCard | PendingElicitationCard)[] {
    const { permissionPending, pendingElicitations } = feed.model.interactions;
    return [...permissionPending, ...pendingElicitations];
  }

  function open(): (PendingPermissionCard | PendingElicitationCard)[] {
    // An answer that died with its connection is asked again.
    if (client.connection() !== "live") answered.clear();
    return pending()
      .filter(card => !answered.has(card.interactionId))
      .sort((a, b) => (a.interactionOrder ?? 0) - (b.interactionOrder ?? 0));
  }

  function question(): PromptModel | undefined {
    const [card, ...more] = open();
    if (card === undefined) return undefined;
    const model = card.kind === "permission" ? permission(card) : elicitation(card);
    return more.length === 0 ? model : { ...model, title: `${model.title} (${more.length} more after this)` };
  }

  return {
    current() {
      const start = consent();
      if (start !== undefined) return start;
      if (feed.surface() !== "chat" && feed.surface() !== "child") return unsent();
      return closing() ?? auth() ?? recovery() ?? question() ?? crashed() ?? failed() ?? stalled() ?? unsent();
    },
    waiting: () => open().length,
    answered: () => pending().length > 0 && open().length === 0,
  };
}
