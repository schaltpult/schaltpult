// 48-08 (TAB-03): the gesture-bound Duplicate controller. Popup mechanics are
// proven through an injectable window; the controller owns only copy and state.

import assert from "node:assert/strict";
import { CATALOG, messageText } from "../src/messages/catalog.js";
import type { StatusSink } from "../src/messages/deliveryMessages.js";
import { createDuplicateAction, type DuplicateHandle } from "../src/webapp/duplicateAction.js";

type Status = { text: string; kind?: "info" | "error" };

/** The bar's local sink as the controller sees it: catalog code in, copy out. */
function messageSink(status: Status[]): StatusSink {
  return {
    raise(code, _scope, params) {
      const text = code === "duplicate.failed"
        ? messageText("duplicate.failed", params as { reason: string })
        : messageText(code as "duplicate.opening");
      const severity = CATALOG[code].severity;
      status.push({ text, ...(severity === "error" ? { kind: "error" as const } : {}) });
      return undefined;
    },
    clear: () => false,
  };
}

function setup(options: { handle?: DuplicateHandle | null; sendResult?: boolean; origin?: string } = {}) {
  const opened: { url: string; target: string }[] = [];
  const sent: { command: "tab/duplicate" }[] = [];
  const status: Status[] = [];
  const busyCalls: boolean[] = [];
  const events = { closes: 0, navigations: [] as string[] };
  const handle: DuplicateHandle = {
    opener: { retained: true } as unknown,
    location: { replace(url: string) { events.navigations.push(url); } },
    close() { events.closes += 1; },
  };
  const env = {
    openWindow(url: string, target: string) {
      opened.push({ url, target });
      return options.handle === undefined ? handle : options.handle;
    },
    send(command: { command: "tab/duplicate" }) {
      sent.push(command);
      return options.sendResult ?? true;
    },
    status: messageSink(status),
    statusKey: "status:duplicate",
    setBusy(busy: boolean) { busyCalls.push(busy); },
    origin: options.origin ?? "https://app.example",
  };
  return { env, opened, sent, status, busyCalls, events, handle };
}

function last(list: Status[]): Status | undefined {
  return list[list.length - 1];
}

describe("48-08 duplicateAction — activation", () => {
  it("opens about:blank once in the activation, severs the opener and sends one request", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();

    assert.deepEqual(h.opened, [{ url: "about:blank", target: "_blank" }]);
    assert.equal(h.handle.opener, null, "the blank tab must lose its opener synchronously");
    assert.deepEqual(h.sent, [{ command: "tab/duplicate" }]);
    assert.equal(action.busy(), true);
    assert.equal(h.busyCalls[0], true);
    assert.equal(h.status[0]?.text, "Opening a duplicate tab…");
  });

  it("ignores repeat activation while busy", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();
    action.activate();
    action.activate();

    assert.equal(h.opened.length, 1);
    assert.equal(h.sent.length, 1);
  });

  it("ignores activation while unavailable", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.setAvailable(false);
    action.activate();

    assert.equal(h.opened.length, 0);
    assert.equal(h.sent.length, 0);
    assert.equal(action.busy(), false);
  });

  it("reports a blocked pop-up with no request sent and busy cleared at once", () => {
    const h = setup({ handle: null });
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();

    assert.equal(h.sent.length, 0, "a null handle means nothing was requested");
    assert.deepEqual(last(h.status), {
      text: "Could not open a new tab. Allow pop-ups for this site, then try again.",
      kind: "error",
    });
    assert.equal(action.busy(), false);
    assert.equal(h.busyCalls[h.busyCalls.length - 1], false);
  });

  it("returns to idle with the retry copy when the host never answers", () => {
    const h = setup();
    const timers = new Map<number, () => void>();
    let next = 1;
    const action = createDuplicateAction({
      ...h.env,
      setTimer(run: () => void) { const id = next++; timers.set(id, run); return id; },
      clearTimer(id: unknown) { timers.delete(id as number); },
    });
    action.setAvailable(true);
    action.activate();
    assert.equal(action.busy(), true);
    assert.equal(timers.size, 1, "one response deadline is armed");

    const [id, fire] = [...timers.entries()][0]!;
    timers.delete(id); // a fired timeout no longer exists
    fire();
    assert.deepEqual(last(h.status), { text: "Could not duplicate this tab. Try again.", kind: "error" });
    assert.equal(action.busy(), false);
    assert.equal(h.events.closes, 1, "the un-navigated blank tab is closed");
    assert.equal(timers.size, 0, "the deadline does not outlive the action");
  });

  it("clears the response deadline on a settled outcome", () => {
    const h = setup();
    const timers = new Map<number, () => void>();
    let next = 1;
    const action = createDuplicateAction({
      ...h.env,
      setTimer(run: () => void) { const id = next++; timers.set(id, run); return id; },
      clearTimer(id: unknown) { timers.delete(id as number); },
    });
    action.setAvailable(true);
    action.activate();
    action.onTicket("T");
    action.onResult("cloned");
    assert.equal(timers.size, 0);
    assert.equal(action.busy(), false);
  });

  it("closes the blank handle when the request cannot be sent", () => {
    const h = setup({ sendResult: false });
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();

    assert.equal(h.events.closes, 1);
    assert.deepEqual(last(h.status), { text: "Could not duplicate this tab. Try again.", kind: "error" });
    assert.equal(action.busy(), false);
  });
});

describe("48-08 duplicateAction — ticket navigation", () => {
  it("navigates the same handle to the clone fragment once, only while busy", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();
    action.onTicket("TICKET1");

    assert.deepEqual(h.events.navigations, ["https://app.example/#clone=TICKET1"]);
    assert.equal(action.busy(), true, "busy ends on the host result, not at navigation");

    action.onTicket("TICKET2");
    assert.deepEqual(h.events.navigations, ["https://app.example/#clone=TICKET1"], "the ticket is never held for a second navigation");
  });

  it("ignores a ticket when idle", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.onTicket("TICKET1");
    assert.deepEqual(h.events.navigations, []);
  });

  it("stops the response deadline once the host answers with a ticket", () => {
    const h = setup();
    const timers = new Map<number, () => void>();
    let next = 1;
    const action = createDuplicateAction({
      ...h.env,
      setTimer(run: () => void) { const id = next++; timers.set(id, run); return id; },
      clearTimer(id: unknown) { timers.delete(id as number); },
    });
    action.setAvailable(true);
    action.activate();
    assert.equal(timers.size, 1, "one response deadline is armed");

    action.onTicket("T");
    assert.equal(timers.size, 0, "the ticket ends the response deadline");
    for (const fire of [...timers.values()]) fire();

    action.onResult("cloned");
    assert.deepEqual(last(h.status), { text: "Opened a duplicate tab." });
    assert.equal(action.busy(), false);
  });
});

describe("48-08 duplicateAction — outcomes", () => {
  it("reports success and closes nothing once the handle was navigated", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();
    action.onTicket("T");
    action.onResult("cloned");

    assert.deepEqual(last(h.status), { text: "Opened a duplicate tab." });
    assert.equal(action.busy(), false);
    assert.equal(h.events.closes, 0);
  });

  it("reports a host reason on failure", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();
    action.onResult("failed", "no project");

    assert.deepEqual(last(h.status), { text: "Could not duplicate this tab: no project.", kind: "error" });
    assert.equal(action.busy(), false);
    assert.equal(h.events.closes, 1, "an un-navigated blank handle is closed on failure");
  });

  it("reports the retry copy when the failure carries no reason", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();
    action.onResult("failed");

    assert.deepEqual(last(h.status), { text: "Could not duplicate this tab. Try again.", kind: "error" });
    assert.equal(action.busy(), false);
  });

  it("reports source expiry and closes the un-navigated blank handle", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();
    action.onExpired();

    assert.deepEqual(last(h.status), { text: "The duplicate request expired. Try again.", kind: "error" });
    assert.equal(action.busy(), false);
    assert.equal(h.events.closes, 1);
  });

  it("returns to idle on disconnect without writing status and closes the blank handle", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();
    const before = h.status.length;
    action.onDisconnected();

    assert.equal(action.busy(), false);
    assert.equal(h.status.length, before, "the inherited disconnect copy belongs to the shell");
    assert.equal(h.events.closes, 1);
  });

  it("leaves a navigated handle alone on disconnect", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.setAvailable(true);
    action.activate();
    action.onTicket("T");
    action.onDisconnected();

    assert.equal(action.busy(), false);
    assert.equal(h.events.closes, 0, "the clone tab owns the navigated handle");
  });

  it("ignores results that arrive when idle", () => {
    const h = setup();
    const action = createDuplicateAction(h.env);
    action.onResult("cloned");
    action.onExpired();

    assert.deepEqual(h.status, []);
    assert.equal(action.busy(), false);
  });
});
