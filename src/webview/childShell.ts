// 8G4: the restricted child transcript shell out of chatMount.ts. The
// moved bodies are the pre-split text; the mount-scope state they read and
// write is the shared `ctx.viewState` record (N-2).

import type { EmitCommand } from "../wire/clientCommands.js";
import { findAction, reviewAction } from "./chatActions.js";
import type { HostMessage } from "../wire/protocol.js";
import { SHARED_TERMS } from "../presentation/commandCopy.js";
import { h } from "./dom.js";
import type { InteractionCapabilities } from "./capabilities.js";
import { createInteractionForms } from "./interactionForms.js";
import { resetForChildShell, type ChatViewState } from "./chatViewState.js";
import type { ChatVisibility } from "./chatVisibility.js";
import type { ViewPreferences } from "./viewPreferences.js";
import type { createChildStrip } from "./childStrip.js";
import { syncScrollbarWidth } from "./scrollbarWidth.js";
import type { ChatHeaderHandle } from "./chatHeader.js";
import { mountTranscriptSurface, tearDownChatView } from "./chatSurface.js";

/** Mount-scope state and services the child shell closes over. The per-chat
 * state is the one `ChatViewState` record `mountChatView` also reads and
 * writes (shared by reference with the chat shell); the rest are
 * services. */
type ChildShellCtx = {
  viewState: ChatViewState;
  capabilities: InteractionCapabilities;
  chatVisibility: ChatVisibility;
  viewPrefs: ViewPreferences;
  childStrip: ReturnType<typeof createChildStrip>;
  byId(id: string): HTMLElement | null;
  readonly emit: EmitCommand;
  header: ChatHeaderHandle;
  formsUpdate(): void;
  renderSettledCards(): void;
};

type ChildShell = {
  mount(message: Extract<HostMessage, { t: "view"; view: "show-child" }>): void;
};

export function createChildShell(ctx: ChildShellCtx): ChildShell {
function childShell(m: Extract<HostMessage, { t: "view"; view: "show-child" }>): void {
  const app = ctx.byId("app")!;
  app.textContent = "";
  // Parity: the previous view's mounted components die with the view.
  // Root-owned cards die with the previous view —
  // the restricted child shell ships NOTHING user-selectable beyond its own
  // strip; recovery/restart/stalled cards are show-chat-only surfaces.
  tearDownChatView(ctx.viewState, {
    childStrip: ctx.childStrip,
    disposeChildRecovery: () => ctx.header.disposeChildRecovery(),
  });
  resetForChildShell(ctx.viewState, m.chatId, m.childId);

  // The strip + footer come from the shared childStrip module
  // so activation and every live `child-facts` patch share one mapping.
  const built = ctx.childStrip.buildChildStrip(
    {
      chatId: m.chatId,
      childId: m.childId,
      designation: m.designation,
      breadcrumb: m.breadcrumb,
      pinnedNotice: m.pinnedNotice,
      cancelPermitted: m.cancelPermitted,
      cancelPending: m.cancelPending,
      ...(m.cancelConfirmation !== undefined ? { cancelConfirmation: m.cancelConfirmation } : {}),
      ...(m.currentCrumb !== undefined ? { currentCrumb: m.currentCrumb } : {}),
      historical: m.historical,
      usage: m.usage ?? null,
      usageHistorical: m.usageHistorical === true,
      ...(m.costLine !== undefined ? { costLine: m.costLine } : {}),
      dirs: m.dirs ?? {},
      ...(m.historicalBanner !== undefined ? { historicalBanner: m.historicalBanner } : {}),
      ...(m.gapLines !== undefined ? { gapLines: m.gapLines } : {}),
      ...(m.staging !== undefined ? { staging: m.staging } : {}),
    },
    {
      // Local select intent only — the host revalidates and selects the
      // existing view at zero RPCs (never a protocol frame).
      onSelect: (crumb) =>
        ctx.emit("child/select", {
          chatId: crumb.chatId,
          ...(crumb.childId !== undefined ? { childId: crumb.childId } : {}),
        }),
      onCancel: () => ctx.emit("child/cancel-work", { chatId: m.chatId, childId: m.childId }),
      ...(m.unavailable === true ? {} : { actions: [findAction(ctx.viewState), reviewAction(ctx.viewState)] }),
    },
  );
  app.appendChild(built.strip);

  const middle = h("div", "middle");
  const timeline = m.unavailable === true ? null : h("div");
  if (timeline === null) {
    // The dedicated unavailable empty state — the child
    // is unrestorable with NO retained content. Host-built text only; the
    // breadcrumb nav above stays (ancestor navigation); NEVER a
    // silent close or redirect to the root view.
    const empty = h("div", "child-unavailable");
    empty.dataset.role = "child-unavailable";
    // The unavailable state carries its own sentence.
    // An unavailable child also carries the historical banner fact, which is
    // the wrong text for an empty retained view.
    empty.textContent = "This subagent's transcript is unavailable.";
    empty.title = "No retained content exists for this subagent.";
    middle.appendChild(empty);
    app.appendChild(middle);
  } else {
    timeline.dataset.role = "timeline";
    timeline.setAttribute("role", "region");
    timeline.setAttribute("aria-label", SHARED_TERMS.panels.subagentChat);
    // Programmatic focus target for the cancel→cancelling fallback; -1 keeps
    // the region out of the sequential tab order (UI-SPEC focus contract).
    timeline.setAttribute("tabindex", "-1");
    middle.appendChild(timeline);
    app.appendChild(middle);
    mountTranscriptSurface(ctx, { app, middle, timeline }, {
      scope: m.childId,
      onCrashSeen: () => undefined, // Error: recovery stays root-owned
      restoreFocus: () => timeline.focus(),
      includePanels: true,
      // The browser reports the displayed child's own reading
      // position as child/viewport. The native mount (no capability) never
      // creates one, so its output stays byte-unchanged.
      postAnchor: report => ctx.emit("child/viewport", {
        chatId: report.chatId,
        childId: m.childId,
        ...(report.anchorItemId !== undefined ? { anchorItemId: report.anchorItemId } : {}),
        pinned: report.pinned,
      }),
      // The same control, the same factory — the child
      // transcript gets the identical deliberate-return affordance.
      jumpToLatest: true,
    });
  }
  // The recovery banner installs between the strip and this
  // middle region, never inside the transcript.
  ctx.viewState.handles.childRecoveryAnchor = middle;

  // The retained interaction surfaces — pending
  // permission/elicitation cards and settled audit cards render through the
  // SAME keyed machinery; every action posts the existing validated intents,
  // with answers child-targeted at the card's frozen owner (validator gate).
  const forms = createInteractionForms({
    chatId: m.chatId,
    childId: m.childId,
    // The browser shell names the host-supplied owner; the
    // native mount omits the capability and keeps its shipped literal.
    ...(ctx.capabilities.childOwnerDesignation === true ? { childOwnerLabel: m.designation } : {}),
    // A refresh restore never moves focus again.
    focusOnActivation: m.restored !== true,
    capabilities: ctx.capabilities,
    onFormChange: (interactionId, values) => ctx.emit("chat/partial-form", { chatId: m.chatId, childId: m.childId, interactionId, values }),
    placeQuestion: (card, id, afterItemId, order) => ctx.viewState.interactions.questionTimeline?.place(card, id, afterItemId, true, order),
    intents: {
      permissionAnswer: (interactionId, optionId, remember) =>
        ctx.emit("chat/permission-answer", { chatId: m.chatId, childId: m.childId, interactionId, optionId, ...(remember === true ? { remember } : {}) }),
      autoApproveToggle: () => undefined, // physically omitted in child mode
      elicitationAnswer: (interactionId, action, content) => ctx.emit("chat/elicitation-answer", {
        chatId: m.chatId,
        childId: m.childId,
        interactionId,
        action,
        ...(content !== undefined ? { content } : {}),
      }),
      urlOpen: (interactionId) => ctx.emit("chat/url-open", { chatId: m.chatId, childId: m.childId, interactionId }),
      openLocation: (interactionId, index) => ctx.emit("tool/open-location", { chatId: m.chatId, interactionId, index }),
      focusFallback: () => byIdFocus("timeline"),
    },
  });
  ctx.viewState.interactions.forms = forms;
  ctx.formsUpdate();

  const bottom = h("div");
  bottom.dataset.role = "bottom";
  const slot = h("div");
  slot.dataset.role = "interaction-slot";
  forms.mount(slot);
  bottom.append(slot, built.footer);
  app.appendChild(bottom);
  syncScrollbarWidth(app, timeline);
  ctx.renderSettledCards();
}

function byIdFocus(id: string): void {
  ctx.byId(id)?.focus?.();
}
  return { mount: childShell };
}
