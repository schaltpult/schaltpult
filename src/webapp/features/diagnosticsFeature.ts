// 8F1: the diagnostics, traffic and report drawers out of main.ts. The
// moved bodies are the pre-split text; only module-scope reads became `ctx.*`.
// No module-scope mutable state.

import type { OverviewSnapshot } from "../../agentOverview/contract.js";
import type { BrowserActions } from "../browserActions.js";
import { framesOf, type ShellFrameHandler } from "../../client/frameHandler.js";
import type { ProjectNameRecord } from "../projectName.js";
import type { ShellController } from "../shell.js";
import {
  createDiagnosticsView,
  type DiagnosticFilter,
  type DiagnosticsViewState,
} from "./diagnosticsView.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value. The socket gate is a function too: `open()` and the report read
 * must observe the current socket, not the one from mount time. */
export type DiagnosticsFeatureCtx = {
  readonly shell: ShellController;
  readonly drawerHome: HTMLElement;
  readonly browserActions: BrowserActions;
  
  readonly session: Pick<ViewSessionState, "selection">;recentRecords(): readonly ProjectNameRecord[];
  lastOverviewSnapshot(): OverviewSnapshot | undefined;
  postToHost(message: Record<string, unknown>): void;
  socketOpen(): boolean;
};

export type DiagnosticsFeature = {
  mount(): void;
  handleDiagnosticsMessage(message: Record<string, unknown>): void;
  handleTrafficMessage(message: Record<string, unknown>): void;
  handleReportMessage(message: Record<string, unknown>): void;
  readonly frames: ReadonlyMap<string, ShellFrameHandler>;
  open(): void;
  /** The connection is ready again: re-read the open drawer's sections. */
  onConnectionReady(): void;
  /**
   * "Details" on a message: mark and scroll to the entry whose sequence is `ref`
   * once the drawer has it. `refresh` re-reads the ring first (the drawer was
   * already open, so the fresh entry is not in the list yet). A ref the ring no
   * longer holds says so in the status line.
   */
  focusEntry(ref: number | undefined, refresh: boolean): void;
  close(): void;
  failReportInFlight(): void;
};

export function createDiagnosticsFeature(ctx: DiagnosticsFeatureCtx): DiagnosticsFeature {
  const shell = ctx.shell;
  const drawerHome = ctx.drawerHome;
  const browserActions = ctx.browserActions;

  // The diagnostics drawer is shell-owned so it is usable from
  // the welcome/failed-launch surface, not only a live chat. It renders host
  // projections as inert text; it never derives facts and never issues commands.
  const diagnosticsPanel = document.createElement("section");
  diagnosticsPanel.id = "diagnostics";
  diagnosticsPanel.hidden = true;
  diagnosticsPanel.setAttribute("role", "region");
  diagnosticsPanel.setAttribute("aria-label", "Agent diagnostics");

  // The drawer is three persistent sections built once in the UI-SPEC
  // order. Each renderer replaces only its own section body, so a traffic or
  // report refresh can never wipe the diagnostic entries and vice versa.
  const diagnosticsEntriesSection = document.createElement("section");
  diagnosticsEntriesSection.setAttribute("aria-labelledby", "diagnostics-entries-heading");
  const diagnosticsEntriesHeading = document.createElement("h2");
  diagnosticsEntriesHeading.id = "diagnostics-entries-heading";
  diagnosticsEntriesHeading.textContent = "Diagnostic entries";
  const diagnosticsStatus = document.createElement("p");
  diagnosticsStatus.dataset.role = "diagnostics-status";
  // Explicit pre-response state — the host answer always replaces it.
  diagnosticsStatus.textContent = "Diagnostics have not been loaded yet.";
  const diagnosticsEntries = document.createElement("div");
  diagnosticsEntries.dataset.role = "diagnostics-entries";
  // 6.5: a sticky, client-side filter over rows already rendered. The host path
  // never changes; "All" is the only state that shows every kind.
  const diagnosticsFilterBar = document.createElement("div");
  diagnosticsFilterBar.className = "diagnostics-filter";
  diagnosticsFilterBar.dataset.role = "diagnostics-filter-bar";
  diagnosticsFilterBar.setAttribute("role", "group");
  diagnosticsFilterBar.setAttribute("aria-label", "Filter diagnostic entries");
  diagnosticsFilterBar.hidden = true;
  let diagnosticFilter: DiagnosticFilter = "all";
  const diagnosticFilterButtons: Array<{ filter: DiagnosticFilter; button: HTMLButtonElement }> = [];
  for (const filter of ["all", "errors", "stderr", "lifecycle"] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "acp-btn";
    button.dataset.variant = "ghost";
    button.dataset.role = "diagnostics-filter";
    button.dataset.filter = filter;
    button.textContent = `${filter[0]!.toUpperCase()}${filter.slice(1)}`;
    button.setAttribute("aria-pressed", filter === "all" ? "true" : "false");
    button.addEventListener("click", () => setDiagnosticFilter(filter));
    diagnosticFilterButtons.push({ filter, button });
    diagnosticsFilterBar.append(button);
  }
  function setDiagnosticFilter(next: DiagnosticFilter): void {
    diagnosticFilter = next;
    for (const item of diagnosticFilterButtons) {
      item.button.setAttribute("aria-pressed", item.filter === next ? "true" : "false");
    }
    applyDiagnosticFilter();
  }
  function applyDiagnosticFilter(): void {
    for (const group of Array.from(diagnosticsEntries.querySelectorAll<HTMLElement>("[data-role='diagnostic-group']"))) {
      let visible = 0;
      for (const entry of Array.from(group.querySelectorAll<HTMLElement>("[data-role='diagnostic-entry']"))) {
        const shown = diagnosticFilter === "all" || entry.dataset.filter === diagnosticFilter;
        entry.hidden = !shown;
        if (shown) visible += 1;
      }
      group.hidden = visible === 0;
    }
  }
  diagnosticsEntriesSection.append(diagnosticsEntriesHeading, diagnosticsStatus, diagnosticsFilterBar, diagnosticsEntries);

  // The traffic inspector is host-reported state only; the
  // renderer never leads the host with an optimistic toggle or an absent line.
  const trafficSection = document.createElement("section");
  trafficSection.dataset.role = "traffic-section";
  trafficSection.setAttribute("aria-labelledby", "traffic-heading");
  const trafficHeading = document.createElement("h2");
  trafficHeading.id = "traffic-heading";
  trafficHeading.textContent = "Sensitive protocol traffic";
  const trafficWarning = document.createElement("p");
  trafficWarning.id = "traffic-warning";
  trafficWarning.dataset.role = "traffic-warning";
  trafficWarning.textContent = "Traffic capture shows raw protocol frames. Frames may contain prompts, file contents, tool output, credentials or personal data. Capture is never saved and turns off when the server restarts.";
  const trafficToggle = document.createElement("button");
  trafficToggle.type = "button";
  trafficToggle.dataset.role = "traffic-toggle";
  trafficToggle.setAttribute("aria-pressed", "false");
  // Capture cannot be requested before the host reports project
  // authority; only a `{t:'traffic'}` frame re-enables the control.
  trafficToggle.disabled = true;
  trafficToggle.setAttribute("aria-describedby", "traffic-warning traffic-status");
  trafficToggle.textContent = "Enable traffic capture";
  const trafficStatus = document.createElement("p");
  trafficStatus.id = "traffic-status";
  trafficStatus.dataset.role = "traffic-status";
  // The drawer opens on the off copy with no `data-result`; the
  // absent attribute is the observable "host has not answered yet" state, so only
  // renderTraffic ever claims a settled result.
  trafficStatus.textContent = "Off — no traffic is captured.";
  const trafficDropped = document.createElement("p");
  trafficDropped.dataset.role = "traffic-dropped";
  trafficDropped.hidden = true;
  const trafficClear = document.createElement("button");
  trafficClear.type = "button";
  trafficClear.dataset.role = "traffic-clear";
  trafficClear.textContent = "Clear traffic log";
  trafficClear.hidden = true;
  const trafficConfirm = document.createElement("section");
  trafficConfirm.dataset.role = "traffic-confirm";
  trafficConfirm.hidden = true;
  const trafficConfirmPrompt = document.createElement("p");
  trafficConfirmPrompt.textContent = "Clear the captured traffic lines? They cannot be recovered.";
  const trafficConfirmClear = document.createElement("button");
  trafficConfirmClear.type = "button";
  trafficConfirmClear.dataset.role = "traffic-clear-confirm";
  trafficConfirmClear.textContent = "Clear lines";
  const trafficConfirmKeep = document.createElement("button");
  trafficConfirmKeep.type = "button";
  trafficConfirmKeep.dataset.role = "traffic-clear-keep";
  trafficConfirmKeep.textContent = "Keep lines";
  trafficConfirm.append(trafficConfirmPrompt, trafficConfirmClear, trafficConfirmKeep);
  const trafficEmpty = document.createElement("div");
  trafficEmpty.dataset.role = "traffic-empty";
  trafficEmpty.hidden = true;
  const trafficEmptyHeading = document.createElement("p");
  trafficEmptyHeading.textContent = "No traffic lines captured.";
  const trafficEmptyBody = document.createElement("p");
  trafficEmptyBody.textContent = "Traffic lines appear here after capture is enabled.";
  trafficEmpty.append(trafficEmptyHeading, trafficEmptyBody);
  const trafficList = document.createElement("ul");
  trafficList.dataset.role = "traffic-list";
  trafficList.hidden = true;
  trafficSection.append(
    trafficHeading,
    trafficWarning,
    trafficToggle,
    trafficStatus,
    trafficDropped,
    trafficClear,
    trafficConfirm,
    trafficEmpty,
    trafficList,
  );

  // The report section is populated separately; this module owns its fixed position.
  const reportSection = document.createElement("section");
  reportSection.dataset.role = "report-section";
  reportSection.setAttribute("aria-labelledby", "report-heading");
  const reportHeading = document.createElement("h2");
  reportHeading.id = "report-heading";
  reportHeading.textContent = "Configuration report";
  // The report is read only on explicit action — never on
  // drawer open and never from a user-typed project id.
  const reportIntro = document.createElement("p");
  reportIntro.dataset.role = "report-intro";
  reportIntro.textContent = "Sanitized facts for troubleshooting. Argument values, environment values, credentials, raw settings and the full environment are never included.";
  const reportControls = document.createElement("div");
  reportControls.dataset.role = "report-controls";
  const reportRead = document.createElement("button");
  reportRead.type = "button";
  reportRead.dataset.role = "report-read";
  reportRead.textContent = "Read configuration report";
  const reportCopy = document.createElement("button");
  reportCopy.type = "button";
  reportCopy.dataset.role = "report-copy";
  reportCopy.textContent = "Copy report";
  reportControls.append(reportRead, reportCopy);
  const reportStatus = document.createElement("p");
  reportStatus.dataset.role = "report-status";
  const reportBody = document.createElement("div");
  reportBody.dataset.role = "report-body";
  reportSection.append(reportHeading, reportIntro, reportControls, reportStatus, reportBody);

  diagnosticsPanel.append(diagnosticsEntriesSection, trafficSection, reportSection);

  const state: DiagnosticsViewState = { pendingFocusSeq: undefined, trafficEnabled: false };
  const { renderDiagnostics, renderTraffic, reportEmptyState, renderReport } = createDiagnosticsView({
    ctx,
    state,
    diagnosticsFilterBar,
    diagnosticsStatus,
    diagnosticsEntries,
    trafficToggle,
    trafficStatus,
    trafficDropped,
    trafficClear,
    trafficEmpty,
    trafficList,
    reportBody,
    setDiagnosticFilter,
    applyDiagnosticFilter,
    applyPendingFocus,
    hideTrafficConfirmation,
  });

  /** Focus return belongs to the shell drawer (it restores the invoking control). */
  function closeDiagnostics(): void {
    diagnosticsPanel.hidden = true;
  }

  /** Read the diagnostics ring and traffic log only while the drawer is open
   * and the host accepts commands; the report stays an explicit action. */
  function readOpenDrawer(): void {
    if (diagnosticsPanel.hidden || !ctx.socketOpen()) return;
    ctx.postToHost({ command: "diagnostics/read" });
    ctx.postToHost({ command: "traffic/read" });
  }

  function openDiagnostics(): void {
    // Main used to test `diagnosticsPanel.hidden` before calling; the check
    // lives here now that the panel is private to the feature.
    if (!diagnosticsPanel.hidden) return;
    diagnosticsPanel.hidden = false;
    readOpenDrawer();
  }

  /** The ring sequence "Details" asked for; applied by the next render. */

  function applyPendingFocus(): void {
    const seq = state.pendingFocusSeq;
    if (seq === undefined) return;
    state.pendingFocusSeq = undefined;
    let found: HTMLElement | undefined;
    for (const item of Array.from(diagnosticsEntries.querySelectorAll<HTMLElement>("[data-role='diagnostic-entry']"))) {
      if (item.dataset.seq === String(seq)) found = item;
      else delete item.dataset.focused;
    }
    if (found === undefined) {
      diagnosticsStatus.textContent = `${diagnosticsStatus.textContent ?? ""} Entry #${seq} is no longer in the ring.`.trim();
      return;
    }
    // A filter never hides the entry the user asked for.
    setDiagnosticFilter("all");
    found.dataset.focused = "true";
    found.scrollIntoView?.({ block: "center" });
  }

  function handleDiagnosticsMessage(message: Record<string, unknown>): void {
    if (message.t !== "diagnostics") return;
    renderDiagnostics(message);
    return;
  }

  function hideTrafficConfirmation(): void {
    trafficConfirm.hidden = true;
  }

  function handleTrafficMessage(message: Record<string, unknown>): void {
    if (message.t !== "traffic") return;
    renderTraffic(message);
    return;
  }

  /** A transport close while a read is in flight must release the control
   * and the loading body — the host's send no-ops and no frame will arrive. */
  function failReportInFlight(): void {
    if (reportBody.dataset.state !== "loading") return;
    reportRead.disabled = false;
    reportStatus.textContent = "The configuration report is unavailable while the connection is closed.";
    reportStatus.dataset.result = "unavailable";
    reportEmptyState();
  }

  function handleReportMessage(message: Record<string, unknown>): void {
    if (message.t !== "report") return;
    reportRead.disabled = false;
    renderReport(message);
    return;
  }

  function mount(): void {
    drawerHome.append(diagnosticsPanel);
    shell.registerDrawer("diagnostics", "Diagnostics", diagnosticsPanel);

    reportEmptyState();

    reportRead.addEventListener("click", () => {
      // Fail before mutating state — a send during connect/reconnect would
      // otherwise leave the control disabled and the body stuck on "loading".
      if (!ctx.socketOpen()) {
        reportStatus.textContent = "The configuration report is unavailable while the connection is closed.";
        reportStatus.dataset.result = "unavailable";
        return;
      }
      reportRead.disabled = true;
      reportStatus.textContent = "";
      delete reportStatus.dataset.result;
      const reading = document.createElement("p");
      reading.dataset.role = "report-loading";
      reading.textContent = "Reading the configuration report…";
      reportBody.replaceChildren(reading);
      reportBody.dataset.state = "loading";
      // Rides the shell's current project authority; no typed project id.
      ctx.postToHost({ command: "report/read" });
    });

    /** Copy exactly the rendered body — never re-fetch or re-format. */
    reportCopy.addEventListener("click", () => {
      const reportFailure = (): void => {
        reportStatus.textContent = "Copy failed — select the report text and copy it manually.";
        reportStatus.dataset.result = "failed";
      };
      // The shared helper owns the outcome — copied only once the write resolves.
      void browserActions.copyText(reportBody.textContent ?? "").then((outcome) => {
        if (outcome === "copied") {
          reportStatus.textContent = "Report copied.";
          reportStatus.dataset.result = "copied";
          return;
        }
        reportFailure();
      });
    });

    trafficToggle.addEventListener("click", () => {
      if (trafficToggle.disabled) return;
      ctx.postToHost(state.trafficEnabled
        ? { command: "traffic/disable" }
        : { command: "traffic/enable", acknowledge: true });
    });

    trafficClear.addEventListener("click", () => {
      trafficConfirm.hidden = false;
    });

    trafficConfirmClear.addEventListener("click", () => {
      hideTrafficConfirmation();
      // The confirmation button leaves the DOM; focus must not fall to BODY.
      trafficToggle.focus();
      ctx.postToHost({ command: "traffic/clear" });
    });

    trafficConfirmKeep.addEventListener("click", () => {
      hideTrafficConfirmation();
      trafficClear.focus();
    });
  }

  const frames: ReadonlyMap<string, ShellFrameHandler> = new Map<string, ShellFrameHandler>([
    ...framesOf("early", handleDiagnosticsMessage, ["diagnostics"]),
    ...framesOf("early", handleTrafficMessage, ["traffic"]),
    ...framesOf("early", handleReportMessage, ["report"]),
  ]);

  return {
    mount,
    handleDiagnosticsMessage,
    handleTrafficMessage,
    handleReportMessage,
    frames,
    open: openDiagnostics,
    onConnectionReady: readOpenDrawer,
    focusEntry(ref, refresh) {
      if (ref === undefined) return;
      state.pendingFocusSeq = ref;
      if (refresh && ctx.socketOpen()) ctx.postToHost({ command: "diagnostics/read" });
    },
    close: closeDiagnostics,
    failReportInFlight,
  };
}
