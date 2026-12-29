// Shared boot/entry/frame builders for the diagnostics feature suites.
import type { DiagnosticEntry, DiagnosticsFrame } from "../../src/wire/standaloneFrames.js";
import { createDiagnosticsFeature } from "../../src/webapp/features/diagnosticsFeature.js";
import type { ShellController } from "../../src/webapp/shell.js";
import { Element, installDocument, minimalContext } from "./fakeDom.js";

type DiagnosticsFeatureCtx = Parameters<typeof createDiagnosticsFeature>[0];

export function bootDiagnostics(options: { socketOpen?: () => boolean } = {}) {
  const env = minimalContext();
  const restore = installDocument(env.context.document);
  const drawerHome = new Element("div");
  // The fake DOM element stands in for the real HTMLElement the feature mounts into.
  const drawerHomeHost = drawerHome as unknown as HTMLElement;
  const sent: Array<Record<string, unknown>> = [];
  // The feature reads only shell.registerDrawer; the shell suites exercise the rest.
  const shell = { registerDrawer: () => undefined } as unknown as ShellController;
  const session: DiagnosticsFeatureCtx["session"] = {
    selection: { kind: "absent" },
    currentChatId: undefined,
    currentChildId: undefined,
    restoring: false,
    awaitingNextInput: false,
  };
  const browserActions: DiagnosticsFeatureCtx["browserActions"] = {
    copyText: async () => "copy-failed",
    openSafeLink: () => "blocked",
    saveText: () => undefined,
  };
  const feature = createDiagnosticsFeature({
    shell,
    drawerHome: drawerHomeHost,
    browserActions,
    session,
    recentRecords: () => [],
    lastOverviewSnapshot: () => undefined,
    postToHost: (message) => { sent.push(message); },
    socketOpen: options.socketOpen ?? (() => true),
  });
  feature.mount();
  const entriesOf = (root: Element): Element[] => root.querySelectorAll("[data-role='diagnostic-entry']");
  return {
    feature,
    drawerHome,
    sent,
    entriesOf,
    restore,
  };
}

export function diagnosticEntry(
  input: { seq: number; kind: DiagnosticEntry["kind"] } & Record<string, unknown>,
): DiagnosticEntry {
  const { seq, kind, at = "2026-12-10T10:00:00.000Z", projectId = "p", detail = "d", text = "t", ...rest } = input;
  return { seq, at, projectId, kind, detail, text, ...rest } as DiagnosticEntry;
}

export function diagnosticsFrame(entries: DiagnosticEntry[]): DiagnosticsFrame {
  return {
    t: "diagnostics",
    projectId: "p",
    entries,
    truncated: { project: 0, chat: 0 },
    limits: { project: 200, chat: 200 },
  };
}
