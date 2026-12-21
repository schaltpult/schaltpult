// 8F5: the launcher DOM, rendering and open/close out of main.ts. The
// moved bodies are the pre-split text; only module-scope reads became `ctx.*`.
// No module-scope mutable state.

import type { OverviewSnapshot } from "../../agentOverview/contract.js";
import { messageText } from "../../messages/catalog.js";
import { icon } from "../../webview/icons.js";
import { isImeComposing } from "../../webview/ime.js";
import type { ChatDisplay } from "../ackGate.js";
import type { CatalogRecord } from "../catalogRecord.js";
import type { EscapeStack } from "../escapeStack.js";
import { SCOPE_LABELS } from "../scopeLabels.js";
import { cardById, type ShellController } from "../shell.js";
import {
  captureLauncherPrefill,
  chooseLauncherAgent,
  createLauncherState,
  launcherCanStart,
  launcherMode,
  launcherReturnSurface,
  withLauncherCatalog,
  type LauncherCatalogEntry,
  type LauncherState,
} from "../launcherState.js";
import type { ShellNavigation } from "../navigation.js";
import type { ViewSessionState } from "../viewSessionState.js";
import { mintActionId } from "../resumeToken.js";
type RecentRecord = { id: string; canonicalDir: string; directory: "available" | "missing" | "unreachable" };

/** Reassigned shell state is read through functions so the call site sees the
 * live value. `catalogEntries`/`launcherEntries`/`loadLauncherAgents` are
 * main's project catalog until 8F7; `openAgentManagement` is the configuration
 * feature's drawer entry. */
export type LauncherFeatureCtx = {
  readonly shell: ShellController;
  readonly escapeStack: EscapeStack;
  readonly navigation: ShellNavigation;
  
  readonly session: Pick<ViewSessionState, "selection" | "currentChatId">;lastOverviewSnapshot(): OverviewSnapshot | undefined;
  recentRecords(): readonly RecentRecord[];
  catalogEntries(): { readonly projectId: string; readonly entries: readonly CatalogRecord[] } | undefined;
  launcherEntries(entries: readonly CatalogRecord[]): LauncherCatalogEntry[];
  loadLauncherAgents(projectId: string, message: HTMLElement | null): Promise<void>;
  scopeForAgent(agentKey: string): "global" | "project" | undefined;
  chatView(): { retire(): void } | undefined;
  setDisplay(state: ChatDisplay): void;
  clearLoadingConversation(): void;
  postToHost(message: Record<string, unknown>): void;
  /** A start or open is refused while the connection cannot carry commands. */
  connectionIsLive(): boolean;
  openDrawer(key: "projects"): void;
  openAgentManagement(): void;
};

export type LauncherFeature = {
  mount(): void;
  open(sourceChatId?: string): void;
  close(restoreFocus?: boolean): void;
  reopenAfterFailure(reason: string | undefined): void;
  selectAgent(agentKey: string, card?: HTMLButtonElement): void;
  focusChoice(): void;
  isOpen(): boolean;
  isStarting(): boolean;
  /** A launcher start was sent and has not failed or been abandoned since. */
  hasPendingStart(): boolean;
  setStarting(starting: boolean): void;
  /** Connection loss while a start is unanswered: reopen the same pre-start
   * launcher so the user can start again; nothing is re-sent. */
  connectionLost(): void;
  /** A newly presented conversation claims the captured first message once. */
  conversationPresented(chatId: string, startId?: string): void;
  /** The start did not reach a conversation; a later presentation must not consume it. */
  clearPendingPrompt(): void;
  applyCatalog(projectId: string, entries: readonly CatalogRecord[]): void;
  /** The saved-project directory fact; main's empty surface reads it. */
  directoryAvailable(directory: string): boolean;
};

export function createLauncherFeature(ctx: LauncherFeatureCtx): LauncherFeature {
  const shell = ctx.shell;

  // The launcher replaces the old welcome launch list. It
  // is a static #chat-body child; only its agent options and directory change.
  const launcherHeading = document.createElement("h3");
  launcherHeading.id = "launcher-heading";
  launcherHeading.textContent = "New conversation";
  const launcherLead = document.createElement("p");
  launcherLead.dataset.role = "launcher-lead";
  launcherLead.textContent = "Start a conversation without closing your other conversations.";
  const launcherAgentLabel = document.createElement("label");
  launcherAgentLabel.htmlFor = "launcher-agent";
  launcherAgentLabel.textContent = "Agent";
  launcherAgentLabel.className = "launcher-label";
  const launcherAgent = document.createElement("select");
  launcherAgent.id = "launcher-agent";
  // 6.2: the cards are the visible choice; the select stays in the DOM (and
  // visible to Playwright's actionability checks) for `selectOption` callers.
  launcherAgent.className = "sr-only";
  launcherAgent.tabIndex = -1;
  const launcherCards = document.createElement("div");
  launcherCards.id = "launcher-agents";
  launcherCards.className = "launcher-agents";
  launcherCards.dataset.role = "launcher-agents";
  launcherCards.setAttribute("role", "radiogroup");
  launcherCards.setAttribute("aria-label", "Agent");
  const launcherPrefillNote = document.createElement("p");
  launcherPrefillNote.dataset.role = "launcher-prefill-note";
  launcherPrefillNote.textContent = "Agent and directory are prefilled from the current or most recent conversation.";
  const launcherDirectoryLabel = document.createElement("label");
  launcherDirectoryLabel.htmlFor = "launcher-directory";
  launcherDirectoryLabel.textContent = "Working directory";
  const launcherDirectory = document.createElement("input");
  launcherDirectory.id = "launcher-directory";
  launcherDirectory.type = "text";
  launcherDirectory.readOnly = true;
  launcherDirectory.hidden = true;
  launcherDirectory.setAttribute("aria-describedby", "launcher-directory-note");
  const launcherDirectoryChip = document.createElement("div");
  launcherDirectoryChip.className = "launcher-directory-chip";
  launcherDirectoryChip.dataset.role = "launcher-directory-chip";
  const launcherDirectoryValue = document.createElement("span");
  launcherDirectoryValue.className = "launcher-directory-chip-path";
  const launcherDirectoryChange = document.createElement("button");
  launcherDirectoryChange.type = "button";
  launcherDirectoryChange.className = "acp-btn";
  launcherDirectoryChange.dataset.variant = "ghost";
  launcherDirectoryChange.textContent = "Change";
  launcherDirectoryChip.append(launcherDirectoryValue, launcherDirectoryChange);
  const launcherDirectoryNote = document.createElement("p");
  launcherDirectoryNote.id = "launcher-directory-note";
  launcherDirectoryNote.dataset.role = "launcher-directory-note";
  const launcherFirstMessageLabel = document.createElement("label");
  launcherFirstMessageLabel.htmlFor = "launcher-first-message";
  launcherFirstMessageLabel.className = "launcher-label";
  launcherFirstMessageLabel.textContent = "First message (optional)";
  const launcherFirstMessage = document.createElement("textarea");
  launcherFirstMessage.id = "launcher-first-message";
  launcherFirstMessage.rows = 3;
  launcherFirstMessage.placeholder = "Optional: what should the agent work on?";
  const launcherStatus = document.createElement("p");
  launcherStatus.id = "launcher-status";
  launcherStatus.dataset.role = "launcher-status";
  launcherStatus.setAttribute("role", "status");
  launcherStatus.setAttribute("aria-live", "polite");
  const launcherActions = document.createElement("div");
  launcherActions.dataset.role = "launcher-actions";
  const launcherStart = document.createElement("button");
  launcherStart.id = "launcher-start";
  launcherStart.type = "button";
  launcherStart.className = "acp-btn";
  launcherStart.dataset.variant = "primary";
  launcherStart.textContent = "Start";
  const launcherCancel = document.createElement("button");
  launcherCancel.id = "launcher-cancel";
  launcherCancel.type = "button";
  launcherCancel.className = "acp-btn";
  launcherCancel.dataset.variant = "ghost";
  launcherCancel.textContent = "Cancel";
  /** The one secondary escape hatch — configure agents or reopen
   * the project; it is hidden in the ready state. */
  const launcherExtra = document.createElement("button");
  launcherExtra.id = "launcher-extra";
  launcherExtra.type = "button";
  launcherExtra.className = "acp-btn";
  launcherExtra.dataset.variant = "ghost";
  launcherExtra.hidden = true;
  launcherActions.append(launcherStart, launcherCancel, launcherExtra);

  /** The launcher's prefill is captured once at open and dies
   * with the open; later snapshots never move it under the user. */
  let launcherState: LauncherState | undefined;
  let launcherCatalogSignature: string | undefined;
  /** A start row is in flight; a host failure notice reopens the same launcher. */
  let launcherStarting = false;
  let launcherStartPending = false;

  /** One agent projection for the launcher select, open or closed. */
  function renderLauncherOptions(catalog: readonly LauncherCatalogEntry[]): void {
    const signature = catalog.map(entry => `${entry.agentKey}\u0000${entry.displayName}\u0000${entry.title ?? ""}`).join("\u0001");
    if (signature === launcherCatalogSignature) return;
    launcherCatalogSignature = signature;
    launcherAgent.replaceChildren(...catalog.map(entry => {
      const option = document.createElement("option");
      option.value = entry.agentKey;
      option.textContent = entry.displayName;
      if (entry.title !== undefined) option.title = entry.title;
      return option;
    }));
  }

  /** 6.2: the visible agent choice is a radiogroup; the select mirrors it. The
   * cards are rebuilt only when their projection changes, so arrow-key focus
   * survives a selection render. */
  let launcherCardsSignature: string | undefined;
  let launcherCardNodes: HTMLButtonElement[] = [];

  function launcherScopeOf(agentKey: string): "global" | "project" | undefined {
    return ctx.scopeForAgent(agentKey);
  }

  function renderLauncherCards(state: LauncherState): void {
    const signature = state.catalog
      .map(entry => `${entry.agentKey}\u0000${entry.displayName}\u0000${entry.description ?? entry.title ?? ""}\u0000${launcherScopeOf(entry.agentKey) ?? ""}`)
      .join("\u0001");
    if (signature !== launcherCardsSignature) {
      launcherCardsSignature = signature;
      launcherCardNodes = state.catalog.map(entry => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "launcher-agent";
        card.setAttribute("role", "radio");
        card.dataset.agentKey = entry.agentKey;
        const slot = document.createElement("span");
        slot.className = "launcher-agent-icon";
        slot.setAttribute("aria-hidden", "true");
        slot.append(icon("bot", 16));
        const name = document.createElement("span");
        name.className = "launcher-agent-name";
        name.textContent = entry.displayName;
        card.append(slot, name);
        const scope = launcherScopeOf(entry.agentKey);
        if (scope !== undefined) {
          const chip = document.createElement("span");
          chip.className = "acp-chip launcher-agent-scope";
          chip.textContent = SCOPE_LABELS[scope];
          if (scope === "project") chip.dataset.tone = "accent";
          card.append(chip);
        }
        if (entry.title !== undefined) card.title = entry.title;
        // The card carries a description, never an argv dump; without one
        // the name stands alone.
        if (entry.description !== undefined) {
          const description = document.createElement("span");
          description.className = "launcher-agent-desc";
          description.textContent = entry.description;
          card.append(description);
        }
        card.addEventListener("click", () => selectLauncherAgent(entry.agentKey, card));
        card.addEventListener("keydown", onLauncherCardKey);
        return card;
      });
      launcherCards.replaceChildren(...launcherCardNodes);
    }
    for (const card of launcherCardNodes) {
      const checked = card.dataset.agentKey === state.agentKey;
      card.setAttribute("aria-checked", checked ? "true" : "false");
      card.tabIndex = checked ? 0 : -1;
    }
    launcherCards.hidden = state.catalog.length === 0;
  }

  function selectLauncherAgent(agentKey: string, card?: HTMLButtonElement): void {
    if (launcherState === undefined) return;
    if (launcherAgent.value !== agentKey) {
      launcherAgent.value = agentKey;
      launcherAgent.dispatchEvent(new Event("change", { bubbles: true }));
    }
    card?.focus();
  }

  function onLauncherCardKey(event: KeyboardEvent): void {
    const key = event.key;
    if (key === "Enter" && !isImeComposing(event)) {
      event.preventDefault();
      startLauncher();
      return;
    }
    if (key !== "ArrowRight" && key !== "ArrowDown" && key !== "ArrowLeft" && key !== "ArrowUp"
      && key !== "Home" && key !== "End") return;
    event.preventDefault();
    if (launcherCardNodes.length === 0) return;
    const origin = event.currentTarget as HTMLButtonElement | null;
    const index = origin === null ? -1 : launcherCardNodes.indexOf(origin);
    let next = index;
    if (key === "Home") next = 0;
    else if (key === "End") next = launcherCardNodes.length - 1;
    else if (key === "ArrowRight" || key === "ArrowDown") next = (index + 1) % launcherCardNodes.length;
    else next = (index - 1 + launcherCardNodes.length) % launcherCardNodes.length;
    const target = launcherCardNodes[next]!;
    selectLauncherAgent(target.dataset.agentKey ?? "", target);
  }

  function focusLauncherChoice(): void {
    const checked = launcherCardNodes.find(card => card.getAttribute("aria-checked") === "true") ?? launcherCardNodes[0];
    if (checked !== undefined) checked.focus();
    else if (!launcherExtra.hidden) launcherExtra.focus();
    else launcherAgent.focus();
  }

  let launcherDirectoryEditing = false;
  /** The start's captured first message plus the opaque id correlating it with
   * the chat this start creates; any other presentation is ignored. */
  let launcherPendingPrompt: { readonly text: string; readonly startId: string } | undefined;
  function applyLauncherDirectory(): void {
    const value = launcherDirectory.value;
    launcherDirectoryValue.textContent = value === "" ? "No working directory" : value;
    launcherDirectoryValue.title = value;
    launcherDirectory.hidden = !launcherDirectoryEditing;
    launcherDirectoryChip.hidden = launcherDirectoryEditing;
  }

  launcherDirectoryChange.addEventListener("click", () => {
    launcherDirectoryEditing = true;
    applyLauncherDirectory();
    launcherDirectory.focus();
  });

  function renderLauncher(): void {
    const state = launcherState;
    if (state === undefined) return;
    renderLauncherOptions(state.catalog);
    renderLauncherCards(state);
    const mode = launcherMode(state);
    launcherAgent.value = state.agentKey;
    launcherAgent.disabled = state.catalog.length === 0;
    // An unavailable directory renders empty with its own note.
    launcherDirectory.value = mode === "directory-unavailable" ? "" : state.directory;
    launcherDirectory.title = launcherDirectory.value;
    applyLauncherDirectory();
    const canStart = launcherCanStart(state);
    launcherStart.disabled = !canStart;
    launcherStart.title = canStart ? "" : "Choose an agent and a resolved working directory to start.";
    launcherExtra.hidden = mode === "ready";
    launcherExtra.textContent = mode === "zero-agents" ? "Open agent management" : "Choose a project";
    launcherDirectoryNote.textContent = mode === "zero-agents"
      ? "No agents are configured."
      : mode === "directory-unavailable"
        ? "Working directory unavailable for this tab."
        : (canStart ? "" : "Choose an agent and a resolved working directory to start.");
  }

  /** The saved-project catalog is the directory fact for the bound project
   * (GET /api/projects); an unsaved project the server just opened is available. */
  function directoryAvailable(directory: string): boolean {
    const selection = ctx.session.selection;
    const recentRecords = ctx.recentRecords();
    if (directory === "" || selection.kind !== "present") return false;
    const bound = selection;
    const record = recentRecords.find(candidate => candidate.id === bound.projectId);
    if (record === undefined) return true;
    if (directory !== bound.canonicalDir && directory !== record.canonicalDir) return true;
    return record.directory === "available";
  }

  function mount(): void {
    shell.regions.launcher.replaceChildren(
      launcherHeading, launcherLead, launcherAgentLabel, launcherCards, launcherAgent, launcherPrefillNote,
      launcherDirectoryLabel, launcherDirectoryChip, launcherDirectory, launcherDirectoryNote,
      launcherFirstMessageLabel, launcherFirstMessage,
      launcherStatus, launcherActions,
    );
    launcherDirectoryChange.addEventListener("click", () => {
      launcherDirectoryEditing = true;
      applyLauncherDirectory();
      launcherDirectory.focus();
    });
    launcherAgent.addEventListener("change", () => {
      if (launcherState === undefined) return;
      launcherState = chooseLauncherAgent(launcherState, launcherAgent.value);
      renderLauncher();
    });
    launcherStart.addEventListener("click", () => { startLauncher(); });
    launcherDirectory.addEventListener("keydown", event => {
      if (event.key !== "Enter" || isImeComposing(event)) return;
      event.preventDefault();
      startLauncher();
    });
    launcherFirstMessage.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.shiftKey || isImeComposing(event)) return;
      event.preventDefault();
      startLauncher();
    });
    launcherExtra.addEventListener("click", () => {
      const mode = launcherState === undefined ? "ready" : launcherMode(launcherState);
      closeLauncher(false);
      // Zero agents: agent definition management is the action that makes a start possible.
      if (mode === "zero-agents") ctx.openAgentManagement();
      else ctx.openDrawer("projects");
    });
    launcherCancel.addEventListener("click", () => closeLauncher(true));
  }

  /** Start is one path: the button, Enter on a card, the directory field and
   * the first-message field all call it. The first message rides until the
   * new conversation is presented, then goes through the normal send command. */
  function startLauncher(): boolean {
    const selection = ctx.session.selection;
    const currentChatId = ctx.session.currentChatId;
    const state = launcherState;
    if (launcherStarting || state === undefined || selection.kind !== "present" || !launcherCanStart(state)) {
      renderLauncher();
      return false;
    }
    if (!ctx.connectionIsLive()) {
      launcherStatus.textContent = messageText("launch.connection-lost");
      launcherStatus.dataset.result = "refused";
      return false;
    }
    const firstMessage = launcherFirstMessage.value;
    if (firstMessage.length > 0) {
      launcherPendingPrompt = { text: firstMessage, startId: mintActionId() };
    } else {
      launcherPendingPrompt = undefined;
    }
    launcherStartPending = true;
    launcherStart.disabled = true;
    launcherStatus.textContent = "Starting conversation…";
    launcherStatus.dataset.result = "";
    launcherStarting = true;
    ctx.navigation.release();
    ctx.escapeStack.close("launcher");
    shell.showSurface("empty");
    ctx.setDisplay("empty");
    // The host decides between the existing exact grant and a consent card.
    // A start from a live chat is owner-scoped — the validator
    // requires the presented chatId so a forged click cannot start over another
    // chat. A first start has no live chat and sends no chatId.
    ctx.postToHost({
      command: "welcome/click",
      name: state.agentKey,
      ...(currentChatId !== undefined ? { chatId: currentChatId } : {}),
      ...(launcherPendingPrompt !== undefined ? { startId: launcherPendingPrompt.startId } : {}),
    });
    return true;
  }

  function conversationPresented(chatId: string, startId?: string): void {
    const pending = launcherPendingPrompt;
    // Only this tab's own start claims the captured first message; presenting
    // any other chat neither sends nor consumes it.
    if (pending === undefined || startId !== pending.startId) return;
    launcherPendingPrompt = undefined;
    ctx.postToHost({ command: "chat/send", chatId, text: pending.text });
  }

  function clearPendingPrompt(): void {
    launcherStartPending = false;
    launcherPendingPrompt = undefined;
  }

  let launcherInvoker: HTMLElement | undefined;
  /** Opens with a prefill captured ONCE from the selected card,
   * else the most recent root, else the bound project's canonical directory. */
  function openLauncher(sourceChatId?: string): void {
    if (!ctx.connectionIsLive()) return;
    const selection = ctx.session.selection;
    const lastOverviewSnapshot = ctx.lastOverviewSnapshot();
    const catalogEntries = ctx.catalogEntries();
    if (selection.kind !== "present") {
      ctx.openDrawer("projects");
      return;
    }
    launcherInvoker = (document.activeElement as HTMLElement | null) ?? undefined;
    const cards = lastOverviewSnapshot?.cards ?? [];
    const selectedCard = sourceChatId === undefined ? undefined : cardById(cards, sourceChatId);
    const prefill = selectedCard === undefined
      ? captureLauncherPrefill({
        cards,
        selection: lastOverviewSnapshot?.selection ?? { t: "none" },
        canonicalDir: selection.canonicalDir,
      })
      : {
        agentKey: selectedCard.agentKey,
        directory: selectedCard.directoryFull !== "" ? selectedCard.directoryFull : selection.canonicalDir,
        sourceChatId: selectedCard.chatId,
      };
    launcherState = createLauncherState(prefill, directoryAvailable(prefill.directory));
    if (catalogEntries?.projectId === selection.projectId) {
      launcherState = withLauncherCatalog(launcherState, ctx.launcherEntries(catalogEntries.entries));
    }
    launcherCatalogSignature = undefined;
    launcherDirectoryEditing = false;
    launcherStartPending = false;
    launcherFirstMessage.value = "";
    launcherPendingPrompt = undefined;
    launcherStatus.textContent = "";
    launcherStatus.dataset.result = "";
    ctx.escapeStack.open("launcher");
    renderLauncher();
    shell.showSurface("launcher");
    ctx.setDisplay("launcher");
    // The launcher replaces the chat surface; a pending-switch line is stale.
    ctx.clearLoadingConversation();
    focusLauncherChoice();
    // Background refresh: the captured agent/directory never move.
    if (catalogEntries?.projectId !== selection.projectId) void ctx.loadLauncherAgents(selection.projectId, null);
  }

  function closeLauncher(restoreFocus = true): void {
    const chatView = ctx.chatView();
    if (!ctx.escapeStack.isOpen("launcher")) return;
    launcherStarting = false;
    launcherStartPending = false;
    launcherPendingPrompt = undefined;
    ctx.escapeStack.close("launcher");
    const surface = launcherState === undefined
      ? (chatView === undefined ? "empty" : "chat")
      : launcherReturnSurface(launcherState, chatView !== undefined);
    launcherState = undefined;
    shell.showSurface(surface);
    ctx.setDisplay(surface === "chat" ? "live" : "empty");
    ctx.clearLoadingConversation();
    if (restoreFocus) launcherInvoker?.focus();
    launcherInvoker = undefined;
  }

  /** A host refusal reopens the SAME captured prefill; nothing is created. */
  function reopenLauncherAfterFailure(reason: string | undefined): void {
    launcherStartPending = false;
    launcherPendingPrompt = undefined;
    if (launcherState === undefined) return;
    ctx.escapeStack.open("launcher");
    renderLauncher();
    shell.showSurface("launcher");
    ctx.setDisplay("launcher");
    launcherStatus.textContent = reason !== undefined && reason !== ""
      ? `Could not start the conversation: ${reason}`
      : "Could not start the conversation.";
    launcherStatus.dataset.result = "refused";
    focusLauncherChoice();
  }

  function connectionLost(): void {
    if (!launcherStarting) return;
    launcherStarting = false;
    reopenLauncherAfterFailure(messageText("launch.connection-lost"));
  }

  function applyCatalog(projectId: string, entries: readonly CatalogRecord[]): void {
    const catalog = ctx.launcherEntries(entries);
    const selection = ctx.session.selection;
    if (launcherState !== undefined) {
      if (selection.kind === "present" && selection.projectId === projectId) {
        launcherState = withLauncherCatalog(launcherState, catalog);
        renderLauncher();
      }
    } else if (selection.kind === "present" && selection.projectId === projectId) {
      // The closed launcher is still the project's agent projection: its option
      // list exists before the first open (closed state, no selection applied).
      renderLauncherOptions(catalog);
      launcherAgent.value = catalog[0]?.agentKey ?? "";
    }
  }

  return {
    mount,
    open: openLauncher,
    close: closeLauncher,
    reopenAfterFailure: reopenLauncherAfterFailure,
    selectAgent: selectLauncherAgent,
    focusChoice: focusLauncherChoice,
    isOpen: () => ctx.escapeStack.isOpen("launcher"),
    isStarting: () => launcherStarting,
    hasPendingStart: () => launcherStartPending,
    setStarting: starting => { launcherStarting = starting; },
    connectionLost,
    conversationPresented,
    clearPendingPrompt,
    applyCatalog,
    directoryAvailable,
  };
}
