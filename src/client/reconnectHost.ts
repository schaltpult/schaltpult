// The reconnect machine construction for the tab lifecycle: the machine owns
// every retry and the shell reset ordering of its onConnection tick.

import { createReconnect, type Reconnect } from "./reconnect.js";
import { LOCAL_KEYS } from "./localMessages.js";
import { localDeliveryKey } from "../messages/deliveryMessages.js";
import type { TabLifecycleFeatureCtx } from "./tabLifecycle.js";

/** What the reconnect tick wipes: this tab's own receipt and selection
 * sentences. The unconfirmed-acceptance sentence is the round trip's only
 * verdict, so it survives; host-owned entries (`Sending…`, a stop outcome, the
 * tab handover) and conditions with their own clear are never wiped here. */
const RECONNECT_WIPE_KEYS = [
  LOCAL_KEYS.loading, LOCAL_KEYS.overview, LOCAL_KEYS.projects,
] as const;

/** The shell callbacks the reconnect machine drives, grouped into one port. */
export type ReconnectHostPort = Pick<
  TabLifecycleFeatureCtx,
  | "timers"
  | "openSocket"
  | "setConnection"
  | "applyConnectionGating"
  | "refreshFailedGating"
  | "resetTransientUi"
  | "session"
  | "localStatus"
  | "localDraft"
  | "filesConnectionRestored"
  | "clearProbeFailures"
  | "noteReceiptsConnectionState"
  | "refreshDuplicateButtonState"
  | "renderPendingStrip"
  | "scheduleAckMeasure"
>;

export function createReconnectHost(ctx: ReconnectHostPort): Reconnect {
  const { localStatus, localDraft } = ctx;
  return createReconnect({
    connect: ctx.openSocket,
    ports: {
      clock: { now: ctx.timers.now },
      timer: { schedule: ctx.timers.schedule, cancel: ctx.timers.cancel },
    },
    onConnection: state => {
      ctx.setConnection(state);
      ctx.applyConnectionGating?.(state);
      ctx.refreshFailedGating?.();
      // The transient local surfaces reset on the way in.
      // From here on, composer edits stay local.
      if (state === "reconnecting") {
        localDraft.connectionLost();
        ctx.resetTransientUi?.();
        // Receipt/selection text leaves the line immediately, before the
        // 250 ms `Reconnecting…` write. §6.1's unconfirmed-acceptance sentence
        // is not receipt text — it is the round trip's only verdict, so it
        // survives this tick.
        for (const key of RECONNECT_WIPE_KEYS) localStatus.clear(key);
        localStatus.clear(LOCAL_KEYS.duplicate);
        const currentChatId = ctx.session.currentChatId;
        if (currentChatId !== undefined) {
          localStatus.clear(localDeliveryKey(currentChatId));
        }
      }
      // A live connection shares edits again; a latch left set would
      // make every later edit look unshared and let a single resync wipe the
      // host draft.
      if (state === "live") {
        localDraft.connectionRestored();
        ctx.filesConnectionRestored?.();
        // A working socket is proof of reachability.
        ctx.clearProbeFailures();
        // The unreachable copy only lives while the origin is unreachable.
        localStatus.clear(LOCAL_KEYS.unreachable);
      }
      // A Restore cannot finish while the connection is not
      // live; the row goes back to a plain row and stays in the slot.
      ctx.noteReceiptsConnectionState(state);
      // The Duplicate control owns its own aria-disabled; recompute it after
      // the gating restored the attributes it added.
      ctx.refreshDuplicateButtonState?.();
      ctx.renderPendingStrip?.();
      ctx.scheduleAckMeasure();
    },
    // The machine owns only its own `Reconnecting…` line.
    // A silent clear must never wipe a sentence another writer (the evicted
    // notice, a receipt) put on the status line in the same install task.
    onStatus: text => {
      if (text === "") {
        localStatus.clear(LOCAL_KEYS.reconnecting);
        return;
      }
      localStatus.clear(LOCAL_KEYS.connection);
      localStatus.clear(LOCAL_KEYS.unreachable);
      localStatus.raise("connection.reconnecting", { kind: "app" }, undefined, { key: LOCAL_KEYS.reconnecting });
    },
  });
}
