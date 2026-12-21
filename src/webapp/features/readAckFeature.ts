// 8F6: the visibility-qualified read acknowledgment out of main.ts. The
// moved bodies are the pre-split text; only module-scope reads became `ctx.*`.
// No module-scope mutable state. The files half of the visibility transition is
// the files feature's callback; this module keeps main's original branch order.

import { createAckGate, visibleRatio, type ChatDisplay, type Rect } from "../ackGate.js";
import { childKey } from "../childFrames.js";
import type { ConnectionState } from "../reconnect.js";
import type { ShellController } from "../shell.js";
import type { ViewSessionState } from "../viewSessionState.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value. `childFrames`/`childResyncRequested` stay in main; the two narrow
 * setters forget the displayed child's base. */
export type ReadAckFeatureCtx = {
  readonly shell: ShellController;
  
  readonly session: Pick<ViewSessionState, "currentChatId" | "currentChildId">;reconnectState(): ConnectionState | undefined;
  postToHost(message: Record<string, unknown>): void;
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

  /** The highest revision this tab already posted an ack for, per (chat, child).
   * A child floor never masks the root's unseen marker. */
  const ackFloorKey = (chatId: string, childId: string | undefined): string => `${chatId}\u0000${childId ?? ""}`;
  const lastAckedRevision = new Map<string, number>();
  const ackGate = createAckGate(ack => {
    const key = ackFloorKey(ack.chatId, ack.childId);
    const previous = lastAckedRevision.get(key) ?? -1;
    if (ack.revision > previous) lastAckedRevision.set(key, ack.revision);
    ctx.postToHost({
      command: "roots/ack",
      chatId: ack.chatId,
      revision: ack.revision,
      ...(ack.childId !== undefined ? { childId: ack.childId } : {}),
    });
  });

  let ackMeasurementScheduled = false;
  /** rAF-coalesced: any number of triggers cost at most one measurement. */
  function scheduleAckMeasure(): void {
    if (ackMeasurementScheduled) return;
    ackMeasurementScheduled = true;
    requestAnimationFrame(() => {
      ackMeasurementScheduled = false;
      measureAck();
    });
  }

  /** One read of every input the predicate takes, in CSS px against the visual
   * viewport. The layout viewport is only a missing-API fallback. */
  function measureAck(): void {
    const region = ctx.shell.regions.chat;
    const visual = window.visualViewport;
    const viewport: Rect = visual === undefined || visual === null
      ? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
      : { left: visual.offsetLeft, top: visual.offsetTop, width: visual.width, height: visual.height };
    ackGate.observe({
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
    });
  }

  /** The revision the renderer has been given for the presented root. Only a
   * frame forwarded to the renderer may be acknowledged. */
  let pendingRenderedRevision: { chatId: string; revision: number; childId?: string } | undefined;
  let ackRenderedScheduled = false;
  function noteRenderedFrame(message: Record<string, unknown>): void {
    const type = message.t;
    if (type !== "snapshot" && type !== "op") return;
    const chatId = message.chatId;
    const revision = message.rev;
    // A child frame is recorded for the DISPLAYED child only;
    // the classifier above already dropped foreign children. A root frame keeps
    // the root path exactly as shipped.
    const childId = typeof message.childId === "string" ? message.childId : undefined;
    if (typeof chatId !== "string" || typeof revision !== "number") return;
    if (chatId !== ctx.session.currentChatId) return;
    if (childId !== ctx.session.currentChildId) return;
    pendingRenderedRevision = { chatId, revision, ...(childId !== undefined ? { childId } : {}) };
    if (ackRenderedScheduled) return;
    ackRenderedScheduled = true;
    requestAnimationFrame(() => {
      ackRenderedScheduled = false;
      const latest = pendingRenderedRevision;
      if (latest !== undefined) ackGate.rendered(latest.chatId, latest.revision, latest.childId);
    });
  }

  const insideElement = (target: EventTarget | null, selector: string): boolean =>
    target instanceof Element && target.closest(selector) !== null;
  const insideChatMount = (target: EventTarget | null): boolean =>
    target instanceof Element && ctx.shell.regions.chatMount.contains(target);

  /** A presentation-time focus (switch restore, strip reveal, mount handshake) is
   * not a user interaction: it must never produce a receipt. The flag
   * covers the synchronous frame handling; the microtask clears it afterwards. */
  let presentingFrame = false;
  function beginPresentation(): void {
    presentingFrame = true;
    queueMicrotask(() => { presentingFrame = false; });
  }

  /** Measure first: the gate decides on fresh geometry, never on a stale observe. */
  function acknowledgeInteraction(): void {
    if (presentingFrame) return;
    measureAck();
    ackGate.interacted();
  }

  function ackedRevision(chatId: string, childId: string | undefined): number {
    return lastAckedRevision.get(ackFloorKey(chatId, childId)) ?? -1;
  }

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
    chatMountRegion.addEventListener("pointerdown", () => acknowledgeInteraction());
    chatMountRegion.addEventListener("keydown", () => {
      if (insideChatMount(document.activeElement)) acknowledgeInteraction();
    });
    for (const type of ["focusin", "beforeinput", "input"] as const) {
      chatMountRegion.addEventListener(type, event => {
        if (insideElement(event.target, "[data-role='composer-input']")) acknowledgeInteraction();
      });
    }
    // Wheel and touchstart on the timeline are the scroll interaction
    // (a deliberate choice); raw scroll events never open the gate.
    for (const type of ["wheel", "touchstart"] as const) {
      chatMountRegion.addEventListener(type, event => {
        if (insideElement(event.target, "[data-role='timeline']")) acknowledgeInteraction();
      }, { passive: true });
    }

    // A document that stops being eligible must close the gate NOW: rAF callbacks
    // do not run while the document is hidden, so a deferred measurement would
    // never observe the transition and the gate would stay open across it.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") {
        ctx.onVisibilityChange();
        measureAck();
        return;
      }
      scheduleAckMeasure();
      ctx.onVisibilityChange();
    });
    window.addEventListener("resize", scheduleAckMeasure);
    window.visualViewport?.addEventListener("resize", scheduleAckMeasure);
    window.visualViewport?.addEventListener("scroll", scheduleAckMeasure);
  }

  return {
    mount,
    beginPresentation,
    noteRenderedFrame,
    scheduleMeasure: scheduleAckMeasure,
    measure: measureAck,
    forgetDisplayedChild,
    ackedRevision,
  };
}
