// Which question stands above the message box, in words and answers. One at a
// time: what blocks the chat comes first, then the agent's questions in the
// order they were asked.

import type { PartialFormValue } from "../application/partialForms.js";
import { COMMAND_COPY, withEllipsis } from "../presentation/commandCopy.js";
import type { PendingElicitationCard, PendingPermissionCard } from "../client/chatModel.js";
import { isLivePhase } from "../client/chatModel.js";
import { authChoices, authGuidance, authHeadline, authManualGuidance } from "../presentation/authChoices.js";
import { chooseText, reviewLine, unsupportedFieldsText, urlWarningText } from "../presentation/elicitationCopy.js";
import {
  CONFLICT_APPEND, CONFLICT_CANCEL, CONFLICT_REPLACE, DISCARD_PROMPT,
  MEANING_FAILED, MEANING_UNCERTAIN, OUTCOME_FAILED, OUTCOME_UNCERTAIN, PREVIEW_NO_TEXT,
} from "../presentation/failedWorkCopy.js";
import { messageText } from "../messages/catalog.js";
import { initialFormValues, isTwoStepForm, ownReplacesChoice, pageAnswered, questionName, questionPages, singleQuestion, validateFormAnswer } from "../presentation/elicitationForm.js";
import { PERMISSION_RULE_COPY } from "../presentation/permissionRulesView.js";
import type { PromptChoice } from "../presentation/promptChoice.js";
import {
  recoveryChoices, recoveryConsequences, recoveryCopy, RESTART_DETAIL, restartCopy,
  STALLED_DETAIL, STALLED_RESTART_DETAIL, stalledCopy,
} from "../presentation/recoveryCopy.js";
import type { ElicitationFieldView } from "../wire/protocol.js";
import type { StopDecision, TuiClient } from "./client.js";
import { choice, words } from "./questions.js";
import { cleanLine, cleanText, literalText } from "./sanitize.js";
import { terminalLink } from "./terminalLink.js";
import type { Theme } from "./theme.js";
import type { PromptModel, PromptRow, PromptShortcut } from "./views/promptPanel.js";

type FormState = {
  values: Record<string, PartialFormValue>;
  errors: Readonly<Record<string, string>>;
  review: boolean;
  /** Of a form with several questions. */
  page: number;
  /** Number fields as typed: "1." is not a number yet. */
  typed: Map<string, string>;
};

type Change = (field: ElicitationFieldView, value: PartialFormValue | undefined) => void;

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
  const copy = COMMAND_COPY["chat.stopAndClose"];
  const title = chatId === client.feed.model.session.currentChatId ? undefined : client.cards().find(card => card.chatId === chatId)?.title;
  return {
    key: `stop:${chatId}`,
    title: title === undefined ? copy.questionThis : copy.question({ title: cleanLine(title) }),
    rows: [
      ...consequences.map((line): PromptRow => words(`- ${cleanLine(line)}`)),
      choice(copy.cancel, () => client.answerStop(false)),
      choice(copy.confirm, () => client.answerStop(true)),
    ],
  };
}

export function createPrompts(client: TuiClient, theme: Theme): Prompts {
  const { feed } = client;
  const forms = new Map<string, FormState>();
  /** Answered here; the host's next push removes them. */
  const answered = new Set<string>();

  const heading = (value: string): PromptRow => words(theme.bold(value));
  const send = (item: PromptChoice): PromptRow => choice(cleanLine(item.label), () => client.command(item.command, item.extra));

  // --- Start, stop, sign-in, recovery ----------------------------------------

  function consent(): PromptModel | undefined {
    const view = feed.prompts.consent;
    if (view === undefined) return undefined;
    return {
      key: `consent:${view.chatId}`,
      title: `Start ${cleanLine(view.displayName)}?`,
      rows: [
        words(theme.warning(cleanText(view.localCodeWarning))),
        ...(view.npxNote === null ? [] : [words(cleanText(view.npxNote))]),
        heading("Command"), words(literalText(view.command)),
        heading(view.args.length === 0 ? "No arguments" : `Arguments (${view.args.length}), one per line`),
        ...view.args.map((argument, index) => words(`${index + 1}. ${argument === "" ? "(empty)" : literalText(argument)}`)),
        ...(view.envKeys.length === 0 ? [] : [heading("Environment variables it sets (values are not shown)"), words(view.envKeys.map(literalText).join(", "))]),
        ...(view.cwd ? [heading("Directory"), words(literalText(view.cwd))] : []),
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
      key: "close", title: COMMAND_COPY["chat.stopAndClose"].questionThis,
      rows: [
        words(cleanText(close.text ?? COMMAND_COPY["chat.stopAndClose"].closeReason)),
        choice(COMMAND_COPY["chat.stopAndClose"].cancel, answer("chat/close-keep")),
        choice(COMMAND_COPY["chat.stopAndClose"].confirm, answer("chat/close-stop")),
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
        ...(guidance === undefined ? [] : [words(guidance)]),
        ...manual.flatMap(method => [
          heading(cleanLine(method.name)),
          ...(method.description === undefined ? [] : [words(cleanText(method.description))]),
          words(authManualGuidance("This client")),
          ...(method.copyText !== undefined
            ? [words(literalText(method.copyText))]
            : [
              ...(method.executable === undefined ? [] : [words(literalText(method.executable))]),
              ...(method.args ?? []).map(argument => words(`  ${literalText(argument)}`)),
              ...(method.cwd === undefined ? [] : [words(`Directory: ${literalText(method.cwd)}`)]),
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
        title: card.confirmNewSession === true ? COMMAND_COPY["recovery.startNewSession"].question : "This chat needs a decision",
        rows: [
          words(cleanText(recoveryCopy(card))),
          ...recoveryConsequences(card).map(line => words(cleanText(line))),
          ...recoveryChoices(card).map(send),
        ],
      };
    }
    if (!isLivePhase(session.turnPhase)) return undefined;
    if (facts.restartState !== null) {
      return {
        key: "restart", title: COMMAND_COPY["chat.restart"].question,
        rows: [
          words(cleanText(restartCopy(facts.restartState))), words(RESTART_DETAIL),
          send({ label: COMMAND_COPY["chat.restart"].cancel, command: "recovery/restart-cancel" }),
          send({ label: COMMAND_COPY["chat.restart"].confirm, command: "recovery/restart-confirm" }),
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
      key: "stalled", title: COMMAND_COPY["turn.stalledTitle"].label,
      rows: [
        words(stalledCopy(health)), words(STALLED_DETAIL), words(STALLED_RESTART_DETAIL),
        send({ label: COMMAND_COPY["chat.restart"].cancel, command: "chat/dismiss-health", extra: turn }),
        send({ label: COMMAND_COPY["turn.stop"].label, command: "chat/cancel-turn", extra: turn }),
        send({ label: withEllipsis(COMMAND_COPY["chat.restart"].label), command: "recovery/restart-request" }),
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
        words(`Not sent in ${cleanLine(row.title)}${position}.`),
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
    const files = row.attachments.length === 0 ? [] : [words(`Files: ${row.attachments.map(file => cleanLine(file.name)).join(", ")}`)];
    const rows: PromptRow[] = [
      words(cleanText(row.text) || PREVIEW_NO_TEXT), ...files,
      ...(row.reason === undefined ? [] : [words(theme.dim(`Reason: ${cleanLine(row.reason)}`))]),
      words(row.outcome === "uncertain" ? MEANING_UNCERTAIN : MEANING_FAILED),
      ...(row.bytesUnavailable === true ? [words(messageText("attachment.bytes-unavailable"))] : []),
    ];
    const title = `${row.outcome === "uncertain" ? OUTCOME_UNCERTAIN : OUTCOME_FAILED}${count > 1 ? ` (${count - 1} more after this)` : ""}`;
    if (busy) return { key: `failed:${itemId}:busy`, title, rows: [...rows, words("Waiting for the server…")] };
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
          choice(COMMAND_COPY["failedWork.discard"].label, () => client.failed.discard(itemId)),
        ],
      };
    }
    return {
      key: `failed:${itemId}`, title,
      rows: [
        ...rows,
        choice(COMMAND_COPY["failedWork.recover"].label, () => client.failed.recover(itemId)),
        ...(canRetry ? [choice(COMMAND_COPY["failedWork.retry"].label, () => client.failed.retry(itemId))] : []),
        choice(withEllipsis(COMMAND_COPY["failedWork.discard"].label), () => { discarding = itemId; }),
      ],
    };
  }

  function crashed(): PromptModel | undefined {
    const { session } = feed.model;
    if (!session.crashed || !session.crashSeen) return undefined;
    return {
      key: "crashed", title: "The agent stopped unexpectedly",
      rows: [words("The chat is kept. Its last messages say why."), send({ label: COMMAND_COPY["recovery.reconnect"].label, command: "chat/reconnect" })],
    };
  }

  // --- The agent's questions -------------------------------------------------

  const fromChild = (card: { childId?: string }): PromptRow[] =>
    card.childId === undefined ? [] : [words(theme.dim("Asked by a subagent."))];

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
          ...rule.lines.map(line => words(literalText(line))),
          words(theme.dim(`${PERMISSION_RULE_COPY.help} ${PERMISSION_RULE_COPY.trust}`)),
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
        words(theme.bold(literalText(card.title))),
        ...(card.toolKind === "" ? [] : [words(`Kind: ${literalText(card.toolKind)}`)]),
        ...card.locations.map(place => words(`File: ${literalText(place.path)}${place.line === undefined ? "" : `:${place.line}`}`)),
        ...(card.rawInput === "" ? [] : [words(literalText(card.rawInput))]),
        ...(card.options.length === 0 ? [words("The agent gave no answers to choose from.")] : []),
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

  /** The same as `refusals`, in the line of keys. */
  function refusalKeys(card: PendingElicitationCard): PromptShortcut[] {
    return [
      { key: "d", label: "decline", run: () => answer(card, "decline") },
      { key: "c", label: "cancel", run: () => answer(card, "cancel") },
    ];
  }

  function elicitation(card: PendingElicitationCard): PromptModel {
    const key = `elicitation:${card.interactionId}`;
    const message = [...fromChild(card), ...(card.message === "" ? [] : [words(cleanText(card.message))])];
    if (card.mode === "url") return link(card, key, message);
    if (card.mode !== "form" && card.fields === undefined) {
      return {
        key, title: "The agent asks", rows: [
          words(`This agent asked an unsupported question type (${cleanLine(card.mode)}).`),
          choice("Cancel", () => answer(card, "cancel")),
        ],
      };
    }
    if (card.unconstructable !== undefined) {
      return {
        key, title: "The agent asks", rows: [
          ...message,
          words(card.unconstructable === "malformed-schema"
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
        words(card.urlOpenable === true ? terminalLink(literalText(card.url ?? ""), card.url ?? "") : literalText(card.url ?? "")),
        ...(card.urlHost === undefined ? [] : [words(`Site: ${theme.bold(literalText(card.urlHost))}`)]),
        ...(card.urlWarnings ?? []).map(code => words(theme.warning(urlWarningText(code)))),
        ...(failure === undefined ? [] : [words(theme.error(`The link was not opened: ${cleanLine(failure)}`))]),
        ...(card.urlOpenable === true
          ? [
            ...(client.canOpenBrowser ? [choice("Open in the browser", () => client.openLink(card.interactionId, "browser"))] : []),
            choice("I opened it myself", () => client.openLink(card.interactionId, "self")),
          ]
          : [words("Only http and https links can be opened.")]),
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
    const change: Change = (field, value) => {
      state.values[field.name] = value === undefined ? "" : value;
      state.errors = Object.fromEntries(Object.entries(state.errors).filter(([name]) => name !== field.name));
      client.command("chat/partial-form", { interactionId: card.interactionId, values: state.values, ...(card.childId === undefined ? {} : { childId: card.childId }) });
    };
    const accept = (): void => answer(card, "accept", Object.keys(state.values).length === 0 ? undefined : state.values);
    const unsupported = card.unsupportedRequired ?? [];
    const pages = unsupported.length > 0 ? undefined : questionPages(fields);
    if (state.review) {
      const labels = new Map(pages?.flatMap(page => page.fields.map((field, at) => [field.name, at === 0 ? page.label : `${page.label}, own answer`] as const)));
      return {
        key: `${key}:review`, title: "You are sending:", shortcuts: refusalKeys(card),
        rows: [
          ...fields.flatMap(field => {
            const value = Object.hasOwn(state.values, field.name) ? state.values[field.name] : undefined;
            if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) return [];
            return [words(cleanText(reviewLine({ ...field, label: labels.get(field.name) ?? field.label }, value)))];
          }),
          ...(pages ?? []).filter(page => !pageAnswered(page, state.values)).map(page => words(theme.dim(`${cleanLine(page.label)}: no answer`))),
          choice("Confirm", accept),
          choice("Back", () => { state.review = false; }),
        ],
      };
    }
    if (unsupported.length > 0) {
      return { key, title: "The agent asks", rows: [...message, words(theme.warning(cleanLine(unsupportedFieldsText(unsupported)))), ...refusals(card)] };
    }
    const submit = (): void => {
      const result = validateFormAnswer(fields, card.required ?? [], state.values);
      state.errors = result.ok ? {} : result.errors;
      if (!result.ok) {
        const wrong = pages?.findIndex(page => page.fields.some(field => Object.hasOwn(result.errors, field.name))) ?? -1;
        if (wrong !== -1) state.page = wrong;
        return;
      }
      // Several questions: one key too many on the last one must not send them all.
      if (pages !== undefined || isTwoStepForm(fields)) state.review = true;
      else accept();
    };
    if (pages !== undefined) {
      const page = pages[state.page]!;
      const [asked, own] = page.fields;
      const last = state.page === pages.length - 1;
      const turn = (by: number): void => { state.page = Math.min(Math.max(state.page + by, 0), pages.length - 1); };
      const next = last ? submit : () => turn(1);
      const tabs = pages.map((entry, at) => {
        const wrong = entry.fields.some(field => Object.hasOwn(state.errors, field.name));
        const mark = wrong ? "!" : pageAnswered(entry, state.values) ? "✓" : entry.fields[0]!.required ? "*" : "";
        const label = `${cleanLine(entry.label)}${mark === "" ? "" : ` ${mark}`}`;
        return at === state.page ? theme.bold(theme.accent(`[${label}]`)) : wrong ? theme.error(label) : theme.dim(label);
      }).join("  ");
      return {
        key, title: `The agent asks: question ${state.page + 1} of ${pages.length}`, shortcuts: refusalKeys(card),
        pages: { at: state.page, turn },
        question: { verb: last ? "review" : "next", several: asked!.control === "multi", submit: next },
        rows: [
          ...message, words(tabs),
          ...questionRows(asked!, own, state, change, next, [page.label], true),
          choice(last ? "Review answers" : "Next question", next),
        ],
      };
    }
    const single = singleQuestion(fields);
    // A needed choice cannot be replaced by an own answer: that form has a Send.
    if (single !== undefined && (single.own === undefined || single.choice.control === "multi" || ownReplacesChoice(single.choice))) {
      const { choice: asked, own } = single;
      const several = asked.control === "multi";
      const { name, text: questionText } = questionName(cleanText(card.message));
      const short = name ?? (asked.label !== asked.name && asked.label.length <= 40 ? asked.label : undefined);
      const value = Object.hasOwn(state.values, asked.name) ? state.values[asked.name] : undefined;
      const count = (Array.isArray(value) ? value.length : 0) + (own !== undefined && (state.values[own.name] ?? "") !== "" ? 1 : 0);
      return {
        key, title: short === undefined ? "The agent asks" : cleanLine(short), shortcuts: refusalKeys(card),
        question: { verb: several ? "send" : "answer", several, submit },
        rows: [
          ...fromChild(card), ...(questionText === "" ? [] : [words(questionText)]),
          ...questionRows(asked, own, state, change, submit, [asked.name, questionText, ...(short === undefined ? [] : [short])], false),
          ...(several ? [choice(count === 0 ? "Send none" : `Send ${count} selected`, submit)] : []),
        ],
      };
    }
    return {
      key, title: "The agent asks", shortcuts: refusalKeys(card),
      rows: [
        ...message, ...fields.flatMap(field => fieldRows(field, state, change)),
        choice(isTwoStepForm(fields) ? "Review" : "Send", submit),
      ],
    };
  }

  /** One question: its choices by number, and the own answer as the last one.
   * `known` are the names of it that are on the screen already. */
  function questionRows(
    asked: ElicitationFieldView, own: ElicitationFieldView | undefined, state: FormState, change: Change, done: () => void, known: readonly string[], marked: boolean,
  ): PromptRow[] {
    const several = asked.control === "multi";
    const replaces = own !== undefined && ownReplacesChoice(asked);
    const value = Object.hasOwn(state.values, asked.name) ? state.values[asked.name] : undefined;
    const chosen = Array.isArray(value) ? value as string[] : [];
    const options = asked.options ?? [];
    const hidden = (asked.optionsTotal ?? options.length) - options.length;
    const number = (at: number): { number: number } | object => at < 9 ? { number: at + 1 } : {};
    const errors = [asked, ...(own === undefined ? [] : [own])].flatMap(field => Object.hasOwn(state.errors, field.name) ? [words(theme.error(cleanLine(state.errors[field.name]!)))] : []);
    const ownValue = own === undefined ? "" : cleanLine(state.typed.get(own.name) ?? String(state.values[own.name] ?? ""));
    return [
      ...(known.includes(asked.label) ? [] : [heading(cleanLine(asked.label))]),
      ...(asked.help === undefined || known.includes(asked.help) ? [] : [words(cleanText(asked.help))]),
      ...(several ? [words(theme.dim(chooseText(asked)))] : []),
      ...(hidden > 0 ? [words(`Showing the first ${options.length} of ${options.length + hidden} options.`)] : []),
      ...errors, words(""),
      ...options.map((option, at): PromptRow => {
        const on = several ? chosen.includes(option.value) : value === option.value;
        return {
          kind: "option", ...number(at), mark: several ? on ? "[x]" : "[ ]" : "",
          label: `${cleanLine(option.label)}${marked && !several && on ? theme.accent(" ✓") : ""}`,
          ...(option.description === undefined ? {} : { about: cleanLine(option.description) }),
          ...(!several && on ? { start: true } : {}),
          run() {
            if (several) return change(asked, on ? chosen.filter(entry => entry !== option.value) : [...chosen, option.value]);
            if (replaces) { state.typed.delete(own!.name); state.values[own!.name] = ""; }
            change(asked, option.value);
            done();
          },
        };
      }),
      ...(own === undefined ? [] : [{
        kind: "input" as const, id: own.name, ...number(options.length), value: ownValue,
        ...(several ? { mark: ownValue === "" ? "[ ]" : "[x]" } : {}),
        placeholder: "Type an answer…",
        set(typed: string) {
          state.typed.set(own.name, typed);
          if (replaces && typed !== "") state.values[asked.name] = "";
          change(own, typed);
        },
        // An empty line is no answer; between questions it only goes on.
        enter: several ? "first" as const : () => { if (marked || String(state.values[own.name] ?? "").trim() !== "") done(); },
      }]),
    ];
  }

  function fieldRows(field: ElicitationFieldView, state: FormState, change: Change): PromptRow[] {
    const name = `${cleanLine(field.label)}${field.required ? " *" : ""}`;
    const help = field.help === undefined ? [] : [words(cleanText(field.help))];
    const problem = state.errors[field.name];
    const errors = problem === undefined ? [] : [words(theme.error(cleanLine(problem)))];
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
            label: cleanLine(option.label),
            ...(option.description === undefined ? {} : { about: cleanLine(option.description) }),
            run: () => change(field, several ? on ? chosen.filter(entry => entry !== option.value) : [...chosen, option.value] : option.value),
          };
        }),
        ...(hidden > 0 ? [words(`Showing the first ${options.length} of ${options.length + hidden} options.`)] : []),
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
