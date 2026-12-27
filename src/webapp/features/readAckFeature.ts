// 8F6: the visibility-qualified read acknowledgment out of main.ts. The
// moved bodies are the pre-split text; only module-scope reads became `ctx.*`.
// No module-scope mutable state. The files half of the visibility transition is
// the files feature's callback; this module keeps main's original branch order.

import type { ClientCommand } from "../../wire/clientCommands.js";
import { visibleRatio, type AckInputs, type ChatDisplay, type Rect } from "../../client/ackGate.js";
import { createReadAcks } from "../../client/readAcks.js";
import { childKey } from "../../client/childFrames.js";
import type { ConnectionState } from "../../client/reconnect.js";
import type { ShellController } from "../shell.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value. `childFrames`/`childResyncRequested` stay in main; the two narrow
 * setters forget the displayed child's base. */
export type ReadAckFeatureCtx = {
  /** Ends the listeners outside the shell. */
  readonly signal: AbortSignal;
  readonly shell: ShellController;
  readonly session: Pick<ViewSessionState, "currentChatId" | "currentChildId">;
  reconnectState(): ConnectionState | undefined;
  postToHost(message: ClientCommand): void;
  onVisibilityChange(): void;
  forgetChildFrame(chatId: string, childId: string): void;
  forgetChildResync(key: string): void;
};

export type ReadAckFeature = {
  mount(): void;
  /** A presentation-time focus is not an interaction. */
  beginPresentation(): void;
  /** Only a frame forwarded to the renderer may be acknowledged. */
  noteRenderedFrame(message: Record<string, unknown>): void;
  scheduleMeasure(): void;
  measure(): void;
  /** The displayed child's base never outlives the display. */
  forgetDisplayedChild(): void;
  /** The highest revision this tab already acked for a (chat, child) pair. */
  ackedRevision(chatId: string, childId: string | undefined): number;
};

export function createReadAckFeature(ctx: ReadAckFeatureCtx): ReadAckFeature {
  // --- Visibility-qualified read acknowledgment -----
  // Only what this document can observe about itself may produce a receipt: the
  // pure gate decides, this block measures, and an interaction inside the chat
  // mount is the only thing that opens it.

  const acks = createReadAcks({
    session: ctx.session,
    postToHost: message => ctx.postToHost(message),
    measure: measureInputs,
    afterPaint: run => { requestAnimationFrame(run); },
  });

  let ackMeasurementScheduled = false;
  /** rAF-coalesced: any number of triggers cost at most one measurement. */
  function scheduleAckMeasure(): void {
    if (ackMeasurementScheduled) return;
    ackMeasurementScheduled = true;
    requestAnimationFrame(() => {
      ackMeasurementScheduled = false;
      acks.observe();
    });
  }

  /** One read of every input the predicate takes, in CSS px against the visual
   * viewport. The layout viewport is only a missing-API fallback. */
  function measureInputs(): AckInputs {
    const region = ctx.shell.regions.chat;
    const visual = window.visualViewport;
    const viewport: Rect = visual === undefined || visual === null
      ? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
      : { left: visual.offsetLeft, top: visual.offsetTop, width: visual.width, height: visual.height };
    return {
      documentVisible: document.visibilityState === "visible",
      display: (region.dataset.display ?? "loading") as ChatDisplay,
      drawerOpen: ctx.shell.drawerKey() !== undefined,
      scrimOpen: !ctx.shell.regions.scrim.hidden,
      visibleRatio: visibleRatio(region.getBoundingClientRect(), viewport),
      chatId: ctx.session.currentChatId,
      // The gate is observed on the displayed child, so its
      // identity is the (chat, child) pair; absent while the root is displayed.
      ...(ctx.session.currentChildId !== undefined ? { childId: ctx.session.currentChildId } : {}),
      // The reconnect machine is the only connection fact.
      connection: ctx.reconnectState() ?? "connecting",
    };
  }

  const insideElement = (target: EventTarget | null, selector: string): boolean =>
    target instanceof Element && target.closest(selector) !== null;
  const insideChatMount = (target: EventTarget | null): boolean =>
    target instanceof Element && ctx.shell.regions.chatMount.contains(target);

  /** The displayed child's base never outlives the display. */
  function forgetDisplayedChild(): void {
    const chatId = ctx.session.currentChatId;
    const childId = ctx.session.currentChildId;
    if (chatId === undefined || childId === undefined) return;
    const key = childKey(chatId, childId);
    ctx.forgetChildFrame(chatId, childId);
    ctx.forgetChildResync(key);
  }

  function mount(): void {
    const chatMountRegion = ctx.shell.regions.chatMount;
    chatMountRegion.addEventListener("pointerdown", () => acks.interacted());
    chatMountRegion.addEventListener("keydown", () => {
      if (insideChatMount(document.activeElement)) acks.interacted();
    });
    for (const type of ["focusin", "beforeinput", "input"] as const) {
      chatMountRegion.addEventListener(type, event => {
        if (insideElement(event.target, "[data-role='composer-input']")) acks.interacted();
      });
    }
    // Wheel and touchstart on the timeline are the scroll interaction
    // (a deliberate choice); raw scroll events never open the gate.
    for (const type of ["wheel", "touchstart"] as const) {
      chatMountRegion.addEventListener(type, event => {
        if (insideElement(event.target, "[data-role='timeline']")) acks.interacted();
      }, { passive: true });
    }

    // A document that stops being eligible must close the gate NOW: rAF callbacks
    // do not run while the document is hidden, so a deferred measurement would
    // never observe the transition and the gate would stay open across it.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") {
        ctx.onVisibilityChange();
        acks.observe();
        return;
      }
      scheduleAckMeasure();
      ctx.onVisibilityChange();
    }, { signal: ctx.signal });
    window.addEventListener("resize", scheduleAckMeasure, { signal: ctx.signal });
    window.visualViewport?.addEventListener("resize", scheduleAckMeasure, { signal: ctx.signal });
    window.visualViewport?.addEventListener("scroll", scheduleAckMeasure, { signal: ctx.signal });
  }

  return {
    mount,
    beginPresentation: acks.beginPresentation,
    noteRenderedFrame: acks.noteRenderedFrame,
    scheduleMeasure: scheduleAckMeasure,
    measure: acks.observe,
    forgetDisplayedChild,
    ackedRevision: acks.ackedRevision,
  };
}
