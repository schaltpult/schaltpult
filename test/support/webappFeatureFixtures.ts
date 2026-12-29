// Typed default contexts for the compiled web app features. Each builder
// returns the complete ctx an untreated feature needs; suites override only
// the ports they observe, so a new ctx port is a compile error here once.

import { createLocalDraft } from "../../src/client/resumeInstall.js";
import { createNavigation } from "../../src/client/navigation.js";
import type { TabLifecycleFeatureCtx } from "../../src/client/tabLifecycle.js";
import type { ViewSessionState } from "../../src/client/viewSessionState.js";
import type { ShellController } from "../../src/webapp/shell.js";
import { Element } from "./fakeDom.js";

type ShellRegions = ShellController["regions"];

export function webappSession(overrides: Partial<ViewSessionState> = {}): ViewSessionState {
  return {
    selection: { kind: "absent" },
    currentChatId: undefined,
    currentChildId: undefined,
    restoring: false,
    awaitingNextInput: false,
    ...overrides,
  };
}

/** A shell whose regions are real fake-DOM elements; shell methods are no-ops. */
export function stubShellRegions(kind: "stop" | "attention" = "stop"): Partial<ShellRegions> {
  const region = (): HTMLElement => new Element("div") as unknown as HTMLElement;
  if (kind === "attention") {
    return {
      headerActions: region(),
      headerMore: region() as HTMLButtonElement,
      chatMount: region(),
    };
  }
  const chatBody = region();
  const chatMount = region();
  const rejectedWork = region();
  const resumeEnded = region();
  (chatBody as unknown as Element).append(
    chatMount as unknown as Element,
    rejectedWork as unknown as Element,
  );
  (chatBody as unknown as Element).append(resumeEnded as unknown as Element);
  return { chatBody, chatMount, rejectedWork, resumeEnded };
}

type ShellOverrides = Partial<Omit<ShellController, "regions">> & { regions?: Partial<ShellRegions> };

function stubShell(overrides: ShellOverrides | undefined, defaultKind: "stop" | "attention"): ShellController {
  const regions = { ...stubShellRegions(defaultKind), ...(overrides?.regions ?? {}) };
  return {
    root: new Element("div") as unknown as HTMLElement,
    setSelection: () => undefined,
    ...(overrides ?? {}),
    regions: regions as ShellRegions,
  } as unknown as ShellController;
}

type TabLifecycleCtx = TabLifecycleFeatureCtx;

export function tabLifecycleCtx(overrides: Partial<TabLifecycleCtx> = {}): TabLifecycleCtx {
  const stored = new Map<string, string>();
  const ctx: TabLifecycleCtx = {
    http: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    timers: { now: () => 0, schedule: () => undefined, cancel: () => undefined },
    sessionStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => { stored.set(key, value); },
      removeItem: (key) => { stored.delete(key); },
    },
    bootFragment: () => "",
    clearBootFragment: () => undefined,
    setConnection: () => undefined,
    agentManagementOpen: () => false,
    localStatus: { raise: () => undefined, clear: () => false },
    localDraft: createLocalDraft(),
    bootProjectHint: null,
    lastChatKey: "last-chat",
    lastProjectKey: "last-project",
    session: webappSession(),
    socket: () => undefined,
    reconnect: () => undefined,
    setReconnect: () => undefined,
    chatMounted: () => false,
    show: () => undefined,
    openSocket: () => undefined,
    setDisplay: () => undefined,
    clearStoredChat: () => undefined,
    clearStoredProject: () => undefined,
    postToHost: () => undefined,
    applyConnectionGating: () => undefined,
    refreshFailedGating: () => undefined,
    resetTransientUi: () => undefined,
    clearProbeFailures: () => undefined,
    noteReceiptsConnectionState: () => undefined,
    filesConnectionRestored: () => undefined,
    showResumeEnded: () => undefined,
    refreshDuplicateButtonState: () => undefined,
    onCloneTicket: () => undefined,
    onCloneResult: () => undefined,
    onCloneExpired: () => undefined,
    renderPendingStrip: () => undefined,
    scheduleAckMeasure: () => undefined,
    applySelectionState: () => undefined,
    loadLauncherAgents: async () => undefined,
    renderNoConversationSurface: () => undefined,
    showRefusal: () => undefined,
    applyConfigurationPreselect: () => undefined,
    refreshConfiguration: async () => undefined,
    settingsOpen: () => false,
    requestSettingsRead: () => undefined,
    noteDraft: () => undefined,
    applyRestoredDraft: () => undefined,
    ...overrides,
  };
  return ctx;
}

type ViewPresentationCtx = Parameters<
  typeof import("../../src/client/viewPresentation.js").createViewPresentationFeature
>[0];

export function viewPresentationCtx(overrides: Partial<ViewPresentationCtx> = {}): ViewPresentationCtx {
  const session = overrides.session ?? webappSession();
  return {
    display: () => undefined,
    clearEndedSurfaces: () => undefined,
    navigation: createNavigation(),
    chatMount: {
      switchRoot: () => undefined,
      ensure: () => undefined,
      consumeFocusAfterSwitch: () => undefined,
      applyRestoredDraft: () => undefined,
    },
    ack: { beginPresentation: () => undefined, forgetDisplayedChild: () => undefined, scheduleMeasure: () => undefined },
    launcher: { setStarting: () => undefined, conversationPresented: () => undefined, clearPendingPrompt: () => undefined },
    stop: { resetForChat: () => undefined, onChatPresented: () => undefined },
    chatView: () => ({}),
    session,
    setDisplay: () => undefined,
    clearLoadingConversation: () => undefined,
    applyShellSelection: () => undefined,
    ...overrides,
  };
}

type StopCtx = Parameters<typeof import("../../src/webapp/features/stopFeature.js").createStopFeature>[0];

export function stopFeatureCtx(
  overrides: Partial<Omit<StopCtx, "shell">> & { shell?: ShellOverrides } = {},
): StopCtx {
  const { shell, ...rest } = overrides;
  return {
    session: webappSession(),
    applyShellSelection: () => undefined,
    forgetDisplayedChild: () => undefined,
    setDisplay: () => undefined,
    clearStoredChat: () => undefined,
    clearLoadingConversation: () => undefined,
    postToHost: () => undefined,
    announce: () => undefined,
    endReceiptOwner: () => undefined,
    forgetChat: () => undefined,
    installed: () => undefined,
    retireChatView: () => undefined,
    resumeEndedTitle: () => undefined,
    ...rest,
    shell: stubShell(shell, "stop"),
  } as StopCtx;
}

type AttentionCtx = Parameters<
  typeof import("../../src/webapp/features/attentionFeature.js").createAttentionFeature
>[0];

export function attentionFeatureCtx(
  overrides: Partial<Omit<AttentionCtx, "shell">> & { shell?: ShellOverrides } = {},
): AttentionCtx {
  const { shell, ...rest } = overrides;
  return {
    pendingAuthority: new Map(),
    navigation: { release: () => undefined },
    session: webappSession(),
    postToHost: () => undefined,
    ...rest,
    shell: stubShell(shell, "attention"),
  } as AttentionCtx;
}
