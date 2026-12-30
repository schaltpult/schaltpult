// The diagnostics drawer's renderers, out of diagnosticsFeature.ts (Q-12). The moved
// bodies are the pre-split text; the drawer elements, the shared state and the
// controller callbacks they used as closure names arrive as `deps`.

import type { OverviewSnapshot } from "../../agentOverview/contract.js";
import { negotiatedProtocolLabel } from "../../presentation/protocolLabel.js";
import { SHARED_TERMS } from "../../presentation/commandCopy.js";
import { chatTitleOf } from "../../client/overviewLookup.js";
import { projectDisplayName, type ProjectNameRecord } from "../projectName.js";
import type { DiagnosticEntry, DiagnosticsFrame, ReportFrame, StandaloneServerFacts, TrafficFrame } from "../../wire/standaloneFrames.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";

export type DiagnosticFilter = "all" | "errors" | "stderr" | "lifecycle";

/** The state the renderers and the controller share. */
export type DiagnosticsViewState = {
  /** The ring sequence "Details" asked for; applied by the next render. */
  pendingFocusSeq: number | undefined;
  trafficEnabled: boolean;
};

type DiagnosticsViewDeps = {
  readonly ctx: {
    readonly session: Pick<ViewSessionState, "selection">;
    recentRecords(): readonly ProjectNameRecord[];
    lastOverviewSnapshot(): OverviewSnapshot | undefined;
  };
  readonly state: DiagnosticsViewState;
  /** The section's own nodes; the filter bar and entries list are built here. */
  readonly dom: {
    readonly diagnosticsStatus: HTMLElement;
    readonly diagnosticsEntries: HTMLElement;
    readonly trafficToggle: HTMLButtonElement;
    readonly trafficStatus: HTMLElement;
    readonly trafficDropped: HTMLElement;
    readonly trafficClear: HTMLButtonElement;
    readonly trafficEmpty: HTMLElement;
    readonly trafficList: HTMLUListElement;
    readonly reportBody: HTMLElement;
  };
  hideTrafficConfirmation(): void;
};

type DiagnosticsView = {
  /** The sticky filter bar the feature places above the entries. */
  readonly diagnosticsFilterBar: HTMLElement;
  renderDiagnostics(message: DiagnosticsFrame): void;
  renderTraffic(message: TrafficFrame): void;
  reportEmptyState(): void;
  renderReport(message: ReportFrame): void;
};

export function createDiagnosticsView(deps: DiagnosticsViewDeps): DiagnosticsView {
  const { ctx, state, hideTrafficConfirmation } = deps;
  const {
    diagnosticsStatus, diagnosticsEntries, trafficToggle, trafficStatus, trafficDropped,
    trafficClear, trafficEmpty, trafficList, reportBody,
  } = deps.dom;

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

  const withDetail = (text: string, detail: string): string => detail === "" ? text : `${text} — ${detail}`;

  function diagnosticLine(entry: DiagnosticEntry): string {
    switch (entry.kind) {
      case "launch": return `${entry.executable} — ${entry.argCount} argument(s) in ${entry.cwd}`;
      case "handshake":
      case "error": return withDetail(entry.outcome, entry.detail);
      case "lifecycle": return entry.outcome;
      case "crash": return `${entry.outcome} — ${entry.text}`;
      // Discovery kinds render their own label, never stderr.
      case "discovery-setup": return `discovery setup: ${entry.outcome}`;
      case "discovery-handshake": return withDetail(`discovery handshake: ${entry.outcome}`, entry.detail);
      case "discovery-listing": return `discovery listing: ${entry.outcome}`;
      case "stderr": return entry.text;
    }
  }

  /** 6.5: the level chip carries the kind word; the message stays mono text.
   * Category, tone and label are derived together so the filter and chip
   * cannot disagree. */
  function diagnosticPresentation(
    kind: DiagnosticEntry["kind"],
    outcome: string,
  ): { category: "errors" | "stderr" | "lifecycle"; label: string; tone: string } {
    switch (kind) {
      case "error": return { category: "errors", label: "Error", tone: "bad" };
      case "crash": return { category: "errors", label: "Crash", tone: "bad" };
      case "stderr": return { category: "stderr", label: "stderr", tone: "warn" };
      case "launch": return { category: "lifecycle", label: "Launch", tone: "info" };
      case "lifecycle": return { category: "lifecycle", label: "Lifecycle", tone: "info" };
      case "handshake":
        return outcome === "initialize-failed"
          ? { category: "errors", label: "Handshake", tone: "bad" }
          : { category: "lifecycle", label: "Handshake", tone: "" };
      case "discovery-handshake":
        return outcome === "initialize-failed"
          ? { category: "errors", label: "Discovery", tone: "bad" }
          : { category: "lifecycle", label: "Discovery", tone: "" };
      case "discovery-listing":
        return outcome === "error"
          ? { category: "errors", label: "Discovery", tone: "bad" }
          : { category: "lifecycle", label: "Discovery", tone: "" };
      case "discovery-setup":
        return outcome === "unknown-agent"
          ? { category: "errors", label: "Discovery", tone: "bad" }
          : { category: "lifecycle", label: "Discovery", tone: "" };
    }
  }

  function diagnosticTime(at: string): string {
    const parsed = Date.parse(at);
    return Number.isNaN(parsed) ? at : new Date(parsed).toLocaleTimeString();
  }

  /** The source chip for a chat or discovery operation. A chat is
   * labelled with its conversation title; the distinguishing id tail (chat ids
   * share a leading time slice) stays in the tooltip. */
  function diagnosticSource(entry: DiagnosticEntry): { text: string; title: string } | undefined {
    const { chatId = "", operationId = "" } = entry;
    if (chatId !== "") {
      const tail = chatId.length > 10 ? chatId.slice(-10) : chatId;
      const title = chatTitleOf(ctx.lastOverviewSnapshot(), chatId);
      // The tooltip keeps ending with the visible text so the chip's own label
      // is still readable in full from the title attribute.
      return title === undefined || title === ""
        ? { text: tail, title: chatId }
        : { text: title, title: `${tail} — ${title}` };
    }
    if (operationId === "") return undefined;
    return {
      text: operationId.length > 10 ? operationId.slice(-10) : operationId,
      title: operationId,
    };
  }

  /** Attribution is host-projected text rendered inert. The
   * discovery/chat precedence mirrors the typed diagnostic scope. Only the
   * discovery line is shown; the chat/project kind lives in `data-attribution`
   * because the source chip already names the conversation. */
  function diagnosticAttribution(entry: DiagnosticEntry): { kind: "project" | "chat" | "discovery"; text: string } {
    const { operationId = "", agentName = "", chatId = "" } = entry;
    if (operationId.length > 0) {
      return { kind: "discovery", text: `Discovery ${agentName} (operation ${operationId})` };
    }
    if (chatId.length > 0) return { kind: "chat", text: SHARED_TERMS.panels.chat };
    return { kind: "project", text: "Project-scoped" };
  }

  function renderDiagnostics(message: DiagnosticsFrame): void {
    const { entries } = message;
    const selection = ctx.session.selection;
    const selectedProjectId = selection.kind === "present" ? selection.projectId : undefined;
    const selectedProjectDir = selection.kind === "present" ? selection.canonicalDir : undefined;
    const resetFilter = (): void => {
      diagnosticsFilterBar.hidden = true;
      setDiagnosticFilter("all");
    };
    // A refused read (forged, unknown or foreign project) answers with its
    // own line and no entries — never the empty state and never a dropped count.
    if (message.refused === true) {
      // An unbound connection has no "this project" to refuse.
      if (message.reason === "unbound") {
        diagnosticsStatus.textContent = "Select a project to read diagnostics.";
        diagnosticsStatus.dataset.result = "unbound";
      } else {
        diagnosticsStatus.textContent = "Refused: diagnostics are unavailable for this project.";
        diagnosticsStatus.dataset.result = "refused";
      }
      diagnosticsEntries.replaceChildren();
      resetFilter();
      state.pendingFocusSeq = undefined;
      return;
    }
    delete diagnosticsStatus.dataset.result;
    const dropped = message.truncated.project;
    diagnosticsStatus.textContent = dropped > 0
      ? `Most recent diagnostics (${dropped} older entr(y/ies) dropped).`
      : "Most recent diagnostics.";
    diagnosticsEntries.replaceChildren();
    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.dataset.role = "diagnostics-empty";
      const heading = document.createElement("p");
      heading.textContent = "No diagnostics recorded for this project yet.";
      const body = document.createElement("p");
      body.textContent = "Open a chat or run discovery to record its launch, lifecycle and failure context.";
      empty.append(heading, body);
      diagnosticsEntries.append(empty);
      resetFilter();
      applyPendingFocus();
      return;
    }
    diagnosticsFilterBar.hidden = false;
    // A fresh snapshot starts on All; a filter never hides the whole list.
    setDiagnosticFilter("all");
    // 6.5: one project heading per group; the entries themselves no longer
    // repeat the project id. Host strings stay inert text.
    const groups = new Map<string, { section: HTMLElement; list: HTMLUListElement }>();
    for (const entry of entries) {
      const { projectId: entryProjectId } = entry;
      let group = groups.get(entryProjectId);
      if (group === undefined) {
        const section = document.createElement("section");
        section.className = "diagnostic-group";
        section.dataset.role = "diagnostic-group";
        section.dataset.projectId = entryProjectId;
        const heading = document.createElement("h3");
        heading.dataset.role = "diagnostic-project";
        const projectName = projectDisplayName(
          ctx.recentRecords(),
          entryProjectId,
          entryProjectId === selectedProjectId ? selectedProjectDir : undefined,
        );
        heading.textContent = projectName === "" ? "Project" : projectName;
        heading.title = entryProjectId;
        const list = document.createElement("ul");
        list.className = "diagnostic-list";
        section.append(heading, list);
        diagnosticsEntries.append(section);
        group = { section, list };
        groups.set(entryProjectId, group);
      }
      const item = document.createElement("li");
      item.dataset.role = "diagnostic-entry";
      const presentation = diagnosticPresentation(entry.kind, "outcome" in entry ? entry.outcome : "");
      item.dataset.kind = entry.kind;
      item.dataset.filter = presentation.category;
      const attribution = diagnosticAttribution(entry);
      item.dataset.attribution = attribution.kind;
      item.dataset.seq = String(entry.seq);
      if (entry.chatId !== undefined) item.dataset.chatId = entry.chatId;

      const meta = document.createElement("div");
      meta.dataset.role = "diagnostic-meta";
      const { at } = entry;
      if (at !== "") {
        const time = document.createElement("time");
        time.dataset.role = "diagnostic-time";
        time.className = "tnum";
        time.dateTime = at;
        time.textContent = diagnosticTime(at);
        time.title = at;
        meta.append(time);
      }
      const levelChip = document.createElement("span");
      levelChip.className = "acp-chip";
      levelChip.dataset.role = "diagnostic-level";
      if (presentation.tone !== "") levelChip.dataset.tone = presentation.tone;
      levelChip.textContent = presentation.label;
      meta.append(levelChip);
      const sourceInfo = diagnosticSource(entry);
      if (sourceInfo !== undefined) {
        const source = document.createElement("span");
        source.className = "acp-chip";
        source.dataset.role = "diagnostic-source";
        source.textContent = sourceInfo.text;
        source.title = sourceInfo.title;
        meta.append(source);
      }
      const lineSpan = document.createElement("span");
      lineSpan.dataset.role = "diagnostic-line";
      lineSpan.textContent = diagnosticLine(entry);
      if (attribution.kind === "discovery") {
        const attributionSpan = document.createElement("span");
        attributionSpan.dataset.role = "diagnostic-attribution";
        attributionSpan.textContent = attribution.text;
        item.append(meta, attributionSpan, lineSpan);
      } else {
        item.append(meta, lineSpan);
      }
      group.list.append(item);
    }
    applyDiagnosticFilter();
    applyPendingFocus();
  }

  function renderTraffic(message: TrafficFrame): void {
    const { lines, bound, dropped } = message;
    const refused = message.refused === true;
    const enabled = bound && !refused && message.enabled;
    state.trafficEnabled = enabled;
    // The toggle reflects host facts only: disabled while the host has no
    // project authority, and never flipped before the host answers.
    trafficToggle.disabled = !bound || refused;
    trafficToggle.setAttribute("aria-pressed", enabled ? "true" : "false");
    trafficToggle.textContent = enabled ? "Disable traffic capture" : "Enable traffic capture";
    if (refused) {
      trafficStatus.textContent = "Refused: traffic capture is unavailable for this project.";
      trafficStatus.dataset.result = "refused";
    } else if (!bound) {
      trafficStatus.textContent = "Traffic capture is unavailable on this connection.";
      trafficStatus.dataset.result = "unavailable";
    } else if (enabled) {
      trafficStatus.textContent = "On — capturing chat and discovery traffic. Frames may contain sensitive content.";
      trafficStatus.dataset.result = "on";
    } else if (lines.length > 0) {
      trafficStatus.textContent = "Off — capture stopped. Lines below were captured before it was disabled.";
      trafficStatus.dataset.result = "off-retained";
    } else {
      trafficStatus.textContent = "Off — no traffic is captured.";
      trafficStatus.dataset.result = "off";
    }
    const served = bound && !refused;
    const showDropped = served && dropped > 0;
    trafficDropped.hidden = !showDropped;
    trafficDropped.textContent = showDropped ? `Older traffic lines dropped: ${dropped}.` : "";
    trafficClear.hidden = !(served && lines.length > 0);
    trafficEmpty.hidden = !(served && lines.length === 0);
    trafficList.replaceChildren();
    trafficList.hidden = !(served && lines.length > 0);
    hideTrafficConfirmation();
    if (!served) return;
    for (const line of lines) {
      const item = document.createElement("li");
      item.dataset.role = "traffic-entry";
      item.dataset.connection = line.connection;
      item.dataset.direction = line.direction;
      item.dataset.class = line.class;
      // Host-rendered, already-redacted text: inert, never re-formatted.
      item.textContent = line.text;
      trafficList.append(item);
    }
  }

  function reportEmptyState(): void {
    const heading = document.createElement("p");
    heading.textContent = "No report has been read yet.";
    const body = document.createElement("p");
    body.textContent = "Choose Read configuration report to add sanitized troubleshooting facts.";
    reportBody.replaceChildren(heading, body);
    reportBody.dataset.state = "empty";
  }

  /** Label host-projected facts as inert text only.
   * Server facts render in every state; project facts only through the bound
   * authority. A refusal shows its line with no project data. */
  function renderReport(message: ReportFrame): void {
    const { server, project } = message;
    const refused = message.refused === true;
    // A report-source failure is not an authorization refusal; it has its
    // own line and still carries whatever server facts were available.
    const failed = message.failed === true;
    reportBody.replaceChildren();
    reportBody.dataset.state = failed ? "failed" : refused ? "refused" : project === undefined ? "unbound" : "bound";
    if (failed) {
      const unavailable = document.createElement("p");
      unavailable.dataset.role = "report-unavailable";
      unavailable.dataset.result = "failed";
      unavailable.textContent = "Report unavailable — the server could not produce a configuration report.";
      reportBody.append(unavailable);
    }
    if (refused) {
      const refusal = document.createElement("p");
      refusal.dataset.role = "report-refused";
      refusal.dataset.result = "refused";
      refusal.textContent = "Refused: this connection is not authorized for the requested project's report.";
      reportBody.append(refusal);
    }
    if (failed || refused) {
      // Only render facts that the host actually sent; a last-resort failure
      // frame carries none.
      if (server !== undefined) reportBody.append(...reportServerFacts(server));
      return;
    }
    if (server !== undefined) reportBody.append(...reportServerFacts(server));
    if (project === undefined) {
      const note = document.createElement("p");
      note.dataset.role = "report-unbound";
      note.textContent = "Select a project to include effective layers, launch shapes and the last agentInfo.";
      reportBody.append(note);
      return;
    }
    const { layers, launchShapes, agentInfo } = project;
    const layersHeading = document.createElement("p");
    layersHeading.dataset.role = "report-layers-heading";
    layersHeading.textContent = "Effective layers:";
    const layersList = document.createElement("ul");
    layersList.dataset.role = "report-layers";
    const layerRows = [["Global", "global"], ["Project", "project"]] as const;
    for (const [label, key] of layerRows) {
      const item = document.createElement("li");
      item.dataset.role = "report-layer";
      item.dataset.layer = key;
      item.textContent = `${label}: ${layers[key] ? "present" : "not present"}`;
      layersList.append(item);
    }
    const shapesHeading = document.createElement("p");
    shapesHeading.dataset.role = "report-shapes-heading";
    shapesHeading.textContent = "Launch shapes:";
    const shapesList = document.createElement("ul");
    shapesList.dataset.role = "report-launch-shapes";
    for (const shape of launchShapes) {
      const item = document.createElement("li");
      item.dataset.role = "report-launch-shape";
      item.textContent = `${shape.name} — ${shape.command} — ${shape.argCount} argument(s), ${shape.hasEnv ? "env present" : "no env"}, ${shape.hasDisplayName ? "display name present" : "no display name"}`;
      shapesList.append(item);
    }
    const infoHeading = document.createElement("p");
    infoHeading.dataset.role = "report-agent-info-heading";
    infoHeading.textContent = "Last agentInfo:";
    reportBody.append(layersHeading, layersList, shapesHeading, shapesList, infoHeading);
    if (agentInfo.length === 0) {
      const empty = document.createElement("p");
      empty.dataset.role = "report-agent-info-empty";
      empty.textContent = "No agent has completed initialization yet.";
      reportBody.append(empty);
      return;
    }
    const infoList = document.createElement("ul");
    infoList.dataset.role = "report-agent-info";
    for (const info of agentInfo) {
      const item = document.createElement("li");
      item.dataset.role = "report-agent-info-row";
      const protocol = info.protocolVersion === undefined ? ""
        : negotiatedProtocolLabel({ version: info.protocolVersion, fellBackFromV2: info.fellBackFromV2 === true });
      item.textContent = `${info.agentName} — ${info.name} ${info.version}${protocol === "" ? "" : ` — ${protocol}`}`;
      infoList.append(item);
    }
    reportBody.append(infoList);
  }

  /** The always-present server tier of a report frame, as inert host facts. */
  function reportServerFacts(server: StandaloneServerFacts): HTMLElement[] {
    const platformLine = document.createElement("p");
    platformLine.dataset.role = "report-platform";
    platformLine.textContent = `Platform: ${server.platform} (${server.arch})`;
    const versionLine = document.createElement("p");
    versionLine.dataset.role = "report-client-version";
    versionLine.textContent = `Client version: ${server.clientVersion}`;
    const { pathDirs } = server;
    const pathHeading = document.createElement("p");
    pathHeading.dataset.role = "report-path-heading";
    pathHeading.textContent = `PATH directories (${pathDirs.length}):`;
    const pathList = document.createElement("ul");
    pathList.dataset.role = "report-path-list";
    for (const dir of pathDirs) {
      const item = document.createElement("li");
      item.dataset.role = "report-path-entry";
      item.textContent = dir;
      pathList.append(item);
    }
    return [platformLine, versionLine, pathHeading, pathList];
  }

  return { diagnosticsFilterBar, renderDiagnostics, renderTraffic, reportEmptyState, renderReport };
}
