// The shared settings controller and frames, without a screen: what both the
// web app and the terminal client send and how they treat server answers.

import assert from "node:assert/strict";
import {
  createSettingsFrames,
  createSettingsSession,
  type SettingsConflict,
  type SettingsFacts,
  type SettingsScope,
  type SettingsValue,
  type SettingsValueFacts,
  type StoredLayer,
} from "../src/client/settingsEdits.js";
import { SETTINGS_KEYS, settingAllowsScope, type SettingsKey } from "../src/domain/settingsCatalog.js";
import { SETTINGS_META } from "../src/presentation/settingsView.js";
import type { ServerFrameOf } from "../src/wire/standaloneFrames.js";
import type { ClientCommand } from "../src/wire/clientCommands.js";

function layer(value: SettingsValue, revision: string) {
  return { value, revision };
}

function facts(overrides: Partial<Record<SettingsKey, Partial<SettingsValueFacts>>> = {}): SettingsFacts {
  const settings = Object.fromEntries(SETTINGS_KEYS.map(key => {
    const base: SettingsValueFacts = { value: SETTINGS_META[key].default, scope: "default", entryRevision: null, layers: {} };
    return [key, { ...base, ...overrides[key] }];
  })) as Record<SettingsKey, SettingsValueFacts>;
  return { revision: "rev-1", settings };
}

function setup(projectId: string | undefined = "p1") {
  const posted: ClientCommand[] = [];
  let usable = true;
  const session = createSettingsSession({
    projectId: () => projectId,
    defaultScope: key => settingAllowsScope(key, "project") ? "project" : "global",
    usable: () => usable,
    post: message => {
      posted.push(message);
      return true;
    },
  });
  const management = (value: SettingsFacts, id: string | null = projectId ?? null): ServerFrameOf<"settings/management"> => ({
    t: "settings/management", projectId: id, revision: value.revision, settings: value.settings,
  } as unknown as ServerFrameOf<"settings/management">);
  const effective = (value: SettingsFacts, changed: SettingsKey[], id = projectId ?? "p1"): ServerFrameOf<"settings/effective"> => ({
    t: "settings/effective", projectId: id, revision: value.revision, settings: value.settings, changed,
  } as unknown as ServerFrameOf<"settings/effective">);
  return {
    session, posted, management, effective,
    setUsable: (next: boolean) => { usable = next; },
  };
}

describe("shared settings session", () => {
  it("saves and removes with the stored revision and the parsed value", () => {
    const { session, posted } = setup();
    session.remember({ t: "settings/management", projectId: "p1", revision: "rev-1", settings: facts({
      busySendMode: { value: "queue", scope: "project", entryRevision: "r1", layers: { project: layer("queue", "r1") } },
    }).settings } as unknown as ServerFrameOf<"settings/management">);
    session.sync();
    session.change("busySendMode", "project", "sendNow");
    assert.equal(session.save("busySendMode", { scope: "project" }).kind, "sent");
    assert.deepEqual(posted.at(-1), {
      command: "settings/save", scope: "project", key: "busySendMode", value: "sendNow", expectedRevision: "r1",
    });
    assert.equal(session.busy("busySendMode"), true);
    assert.equal(session.confirmed("busySendMode", "r2").request?.previous.present, true);

    // The read after a save brings the new revision; a removal uses it.
    session.remember({ t: "settings/management", projectId: "p1", revision: "rev-2", settings: facts({
      busySendMode: { value: "sendNow", scope: "project", entryRevision: "r2", layers: { project: layer("sendNow", "r2") } },
    }).settings } as unknown as ServerFrameOf<"settings/management">);
    session.sync();
    assert.equal(session.remove("busySendMode", { scope: "project" }).kind, "sent");
    assert.deepEqual(posted.at(-1), {
      command: "settings/remove", scope: "project", key: "busySendMode", expectedRevision: "r2",
    });
  });

  it("refuses invalid values, absent removals and offline writes without posting", () => {
    const { session, posted, setUsable } = setup();
    session.remember({ t: "settings/management", projectId: "p1", revision: "rev-1", settings: facts().settings } as unknown as ServerFrameOf<"settings/management">);
    session.sync();
    session.change("inactivityWarningSeconds", "project", "abc");
    const invalid = session.save("inactivityWarningSeconds", { scope: "project" });
    assert.equal(invalid.kind, "invalid");
    assert.match(invalid.kind === "invalid" ? invalid.message : "", /whole number between 0 and 86400/);
    assert.equal(session.save("inactivityWarningSeconds", { scope: "project", value: "90000" }).kind, "invalid");
    assert.equal(session.remove("busySendMode", { scope: "project" }).kind, "nothing-to-remove");
    setUsable(false);
    assert.equal(session.save("inactivityWarningSeconds", { scope: "project", value: "120" }).kind, "offline");
    assert.equal(session.remove("busySendMode", { scope: "project" }).kind, "offline");
    assert.deepEqual(posted, []);
  });

  it("sends logLevel to the global scope even when the project scope is the default", () => {
    const { session, posted } = setup();
    session.remember({ t: "settings/management", projectId: "p1", revision: "rev-1", settings: facts().settings } as unknown as ServerFrameOf<"settings/management">);
    session.sync();
    session.change("logLevel", "global", "debug");
    assert.equal(session.save("logLevel", { scope: "project" }).kind, "sent");
    assert.equal((posted.at(-1) as { scope?: string }).scope, "global");
  });

  it("keeps a dirty draft across a broadcast, reports it once, and treats our own echo as ours", () => {
    const { session } = setup();
    const first = facts({
      inactivityWarningSeconds: { value: 60, scope: "project", entryRevision: "r1", layers: { project: layer(60, "r1") } },
    });
    session.remember({ t: "settings/management", projectId: "p1", revision: "rev-1", settings: first.settings } as unknown as ServerFrameOf<"settings/management">);
    session.sync();
    session.change("inactivityWarningSeconds", "project", "120");
    const second = facts({
      inactivityWarningSeconds: { value: 90, scope: "project", entryRevision: "r2", layers: { project: layer(90, "r2") } },
    });
    session.remember({ t: "settings/management", projectId: "p1", revision: "rev-2", settings: second.settings } as unknown as ServerFrameOf<"settings/management">);
    session.sync();
    assert.equal(session.edit("inactivityWarningSeconds", "project")?.value, "120", "the draft survives");
    assert.equal(session.edit("inactivityWarningSeconds", "project")?.revision, "r1", "the draft keeps its old basis");
    assert.deepEqual(session.overtaken(second, ["inactivityWarningSeconds"]), ["inactivityWarningSeconds"]);

    // A save with a newer edit in flight: the answer's revision is ours, not a foreign change.
    assert.equal(session.save("inactivityWarningSeconds", { scope: "project" }).kind, "sent");
    session.change("inactivityWarningSeconds", "project", "240");
    assert.equal(session.save("inactivityWarningSeconds", { scope: "project" }).kind, "busy", "the second commit waits");
    const { next } = session.confirmed("inactivityWarningSeconds", "r3");
    assert.deepEqual(next, [{ key: "inactivityWarningSeconds", scope: "project" }]);
    assert.equal(session.edit("inactivityWarningSeconds", "project")?.revision, "r3");
    const own = facts({
      inactivityWarningSeconds: { value: 120, scope: "project", entryRevision: "r3", layers: { project: layer(120, "r3") } },
    });
    assert.deepEqual(session.overtaken(own, ["inactivityWarningSeconds"]), [], "our own echo is not another client");
  });

  it("takes over the current value and revision of a rejected write", () => {
    const { session, posted } = setup();
    session.remember({ t: "settings/management", projectId: "p1", revision: "rev-1", settings: facts({
      autoApprovePermissions: { value: "ask", scope: "project", entryRevision: "r1", layers: { project: layer("ask", "r1") } },
    }).settings } as unknown as ServerFrameOf<"settings/management">);
    session.sync();
    session.change("autoApprovePermissions", "project", "allowAll");
    assert.equal(session.save("autoApprovePermissions", { scope: "project" }).kind, "sent");
    session.refused("autoApprovePermissions");
    session.useCurrent("autoApprovePermissions", "project", "ask", "r-new");
    assert.deepEqual(session.edit("autoApprovePermissions", "project"), { value: "ask", revision: "r-new", state: "clean" });
    session.change("autoApprovePermissions", "project", "allowAll");
    session.save("autoApprovePermissions", { scope: "project" });
    assert.equal((posted.at(-1) as { expectedRevision?: string }).expectedRevision, "r-new");
  });
});

describe("shared settings frames", () => {
  it("handles management, effective, saved, removed and rejected like the web app", () => {
    const { session, posted } = setup();
    const notices: SettingsKey[][] = [];
    const statuses: { text: string; result: string }[] = [];
    const conflicts: SettingsConflict[] = [];
    const rowNotices: { key: SettingsKey; scope: SettingsScope; previous: StoredLayer; revision: string | null }[] = [];
    const submits: { key: SettingsKey; scope: SettingsScope }[] = [];
    const handlers = createSettingsFrames(session, {
      render: () => {},
      showChangedNotice: keys => { notices.push(keys); },
      showStatus: (text, result) => { statuses.push({ text, result }); },
      showRowNotice: (key, scope, previous, revision) => { rowNotices.push({ key, scope, previous, revision }); },
      hideConflict: () => {},
      showConflict: conflict => { conflicts.push(conflict); },
      submit: (key, scope) => { submits.push({ key, scope }); },
      otherClient: "another client",
    });
    const base = facts();
    const read: ServerFrameOf<"settings/management"> = {
      t: "settings/management", projectId: "p1", revision: "rev-1", settings: base.settings,
    } as unknown as ServerFrameOf<"settings/management">;
    handlers["settings/management"](read);
    assert.equal(session.facts()?.revision, "rev-1");

    // An unsaved draft is kept and reported when a broadcast overtakes it.
    session.change("busySendMode", "project", "sendNow");
    const broadcast = facts({ busySendMode: { value: "queue", scope: "project", entryRevision: "r2", layers: { project: layer("queue", "r2") } } });
    handlers["settings/effective"]({
      t: "settings/effective", projectId: "p1", revision: "rev-2", settings: broadcast.settings, changed: ["busySendMode"],
    } as unknown as ServerFrameOf<"settings/effective">);
    assert.deepEqual(notices, [["busySendMode"]]);
    assert.equal(session.edit("busySendMode", "project")?.value, "sendNow");

    // A stale save is a conflict naming the current value and revision.
    handlers["settings/rejected"]({
      t: "settings/rejected", operation: "save", scope: "project", key: "busySendMode",
      reason: "stale", entryRevision: "r2", revision: "rev-2", current: "queue",
    } as ServerFrameOf<"settings/rejected">);
    assert.equal(conflicts.length, 1);
    assert.deepEqual(conflicts[0], {
      operation: "save", key: "busySendMode", scope: "project", entryRevision: "r2", current: "queue", reason: "stale",
    });
    assert.equal(statuses.at(-1)?.text, "Not saved — the setting changed in another client.");
    assert.equal(statuses.at(-1)?.result, "stale");

    // A successful save reports Saved and previous, reads again and sends a pending commit.
    session.change("busySendMode", "project", "sendNow");
    assert.equal(session.save("busySendMode", { scope: "project", origin: "user" }).kind, "sent");
    session.change("busySendMode", "project", "queue");
    session.save("busySendMode", { scope: "project" });
    session.remember({ t: "settings/management", projectId: "p1", revision: "rev-2", settings: facts({
      busySendMode: { value: "sendNow", scope: "project", entryRevision: "r3", layers: { project: layer("sendNow", "r3") } },
    }).settings } as unknown as ServerFrameOf<"settings/management">);
    handlers["settings/saved"]({
      t: "settings/saved", scope: "project", key: "busySendMode", entryRevision: "r3", revision: "rev-2",
    } as ServerFrameOf<"settings/saved">);
    assert.equal(statuses.at(-1)?.text, "Saved Send while busy.");
    assert.deepEqual(rowNotices, [{ key: "busySendMode", scope: "project", previous: { present: true, value: "queue" }, revision: "r3" }]);
    assert.equal(posted.at(-1)?.command, "settings/read");
    assert.deepEqual(submits, [{ key: "busySendMode", scope: "project" }]);

    handlers["settings/removed"]({
      t: "settings/removed", scope: "project", key: "busySendMode", entryRevision: null, revision: "rev-3",
    } as ServerFrameOf<"settings/removed">);
    assert.equal(statuses.at(-1)?.text, "Removed the Send while busy value.");

    handlers["settings/rejected"]({
      t: "settings/rejected", operation: "remove", scope: "project", key: "busySendMode",
      reason: "not-found", entryRevision: null, revision: "rev-3", current: null,
    } as ServerFrameOf<"settings/rejected">);
    assert.deepEqual(conflicts.at(-1), {
      operation: "remove", key: "busySendMode", scope: "project", entryRevision: null, current: null, reason: "not-found",
    });
    assert.equal(statuses.at(-1)?.text, "Not removed — the setting changed in another client.");
  });
});
