// Gesture-bound Duplicate controller. No DOM and no storage:
// the shell injects the window handle, the request sender and the status sink.
// The blank handle exists so the pop-up is opened inside the activation itself;
// the one-use ticket is only ever used for a single navigation.
import { raiseDuplicateFailed, raiseTicketStatus, type StatusSink } from "../messages/deliveryMessages.js";

export type DuplicateHandle = {
  opener: unknown;
  location: { replace(url: string): void };
  close(): void;
};

export type DuplicateEnv = {
  openWindow(url: string, target: string): DuplicateHandle | null;
  send(command: { command: "tab/duplicate" }): boolean;
  /** The bar's local message sink and the one key this controller owns (4C). */
  status: StatusSink;
  statusKey: string;
  setBusy(busy: boolean): void;
  origin: string;
  /** Optional timer hooks (tests drive them); the default is the page clock. */
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
};

/** The host answers a duplicate in one round trip. A lost ticket or result
 * frame must not leave the action busy forever with a blank tab open. */
const RESPONSE_TIMEOUT_MS = 15_000;

export type DuplicateAction = {
  activate(): void;
  setAvailable(available: boolean): void;
  onTicket(ticket: string): void;
  onResult(outcome: "cloned" | "failed", reason?: string): void;
  onExpired(): void;
  onDisconnected(): void;
  busy(): boolean;
};

export function createDuplicateAction(env: DuplicateEnv): DuplicateAction {
  let available = false;
  let busyState = false;
  let handle: DuplicateHandle | null = null;
  let navigated = false;
  let timer: unknown;
  const setTimer = env.setTimer ?? ((run: () => void, ms: number): unknown => setTimeout(run, ms));
  const clearTimer = env.clearTimer ?? ((pending: unknown): void => {
    clearTimeout(pending as ReturnType<typeof setTimeout>);
  });

  // The blank handle is closed only while it still shows about:blank; a
  // navigated handle belongs to the clone tab.
  function settle(): void {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
    if (handle !== null && !navigated) {
      try {
        handle.close();
      } catch {
        /* the tab is already gone */
      }
    }
    handle = null;
    navigated = false;
    busyState = false;
    env.setBusy(false);
  }

  return {
    activate() {
      if (!available || busyState) return;
      busyState = true;
      env.setBusy(true);
      raiseTicketStatus(env.status, env.statusKey, "duplicate.opening");

      let opened: DuplicateHandle | null;
      try {
        // Two-argument form only: an opener-suppressing feature token makes
        // Chromium return null on success and would fake a blocked pop-up.
        opened = env.openWindow("about:blank", "_blank");
      } catch {
        opened = null;
      }
      if (opened === null) {
        busyState = false;
        raiseTicketStatus(env.status, env.statusKey, "duplicate.blocked");
        env.setBusy(false);
        return;
      }

      handle = opened;
      try {
        opened.opener = null;
      } catch {
        /* the opener is already severed */
      }
      if (!env.send({ command: "tab/duplicate" })) {
        raiseTicketStatus(env.status, env.statusKey, "duplicate.retry");
        settle();
        return;
      }
      // The host may never answer (lost frame, refused command on an
      // older host); the action must not stay busy with a blank tab.
      timer = setTimer(() => {
        timer = undefined;
        raiseTicketStatus(env.status, env.statusKey, "duplicate.retry");
        settle();
      }, RESPONSE_TIMEOUT_MS);
    },

    setAvailable(next: boolean) {
      available = next;
    },

    onTicket(ticket: string) {
      if (!busyState || handle === null || navigated) return;
      // The ticket is the host's answer, so the response deadline ends here;
      // the ticket's own expiry arrives later as `tab/clone-expired`.
      if (timer !== undefined) {
        clearTimer(timer);
        timer = undefined;
      }
      try {
        handle.location.replace(`${env.origin}/#clone=${ticket}`);
        navigated = true;
      } catch {
        raiseTicketStatus(env.status, env.statusKey, "duplicate.retry");
        settle();
      }
    },

    onResult(outcome, reason) {
      if (!busyState) return;
      if (outcome === "cloned") {
        raiseTicketStatus(env.status, env.statusKey, "duplicate.opened");
      } else if (reason !== undefined && reason !== "") {
        raiseDuplicateFailed(env.status, env.statusKey, reason);
      } else {
        raiseTicketStatus(env.status, env.statusKey, "duplicate.retry");
      }
      settle();
    },

    onExpired() {
      if (!busyState) return;
      raiseTicketStatus(env.status, env.statusKey, "duplicate.expired");
      settle();
    },

    onDisconnected() {
      if (!busyState) return;
      // The shell owns the inherited disconnected copy; this controller only
      // returns the action to idle and drops the blank handle.
      settle();
    },

    busy() {
      return busyState;
    },
  };
}
