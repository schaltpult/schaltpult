// 44-01 (SET-01, SET-04): the pure layered resolver. No filesystem, no
// environment — every case feeds the two durable layers directly.

import assert from "node:assert/strict";
import {
  DEFAULT_AUTO_APPROVE_PERMISSIONS,
  resolveEffectiveSettings,
  settingsEntryRevision,
  toSettingsProjection,
  validateSettingValue,
} from "../src/server/settings.js";
import { sendNowDefaultOf } from "../src/domain/busySendMode.js";
import {
  SETTINGS_KEYS,
  isSettingsKey,
  settingAllowsScope,
} from "../src/domain/settingsCatalog.js";
import { DEFAULT_INACTIVITY_WARNING_SECONDS } from "../src/host/turnWatchdog.js";

describe("effective settings defaults", () => {
  it("resolves the shipped defaults with defining scope default and no revision", () => {
    const effective = resolveEffectiveSettings({ global: {}, project: {} });
    assert.equal(DEFAULT_AUTO_APPROVE_PERMISSIONS, "ask");
    assert.equal(DEFAULT_INACTIVITY_WARNING_SECONDS, 300);
    assert.equal(effective.autoApprovePermissions.value, "ask");
    assert.equal(effective.autoApprovePermissions.scope, "default");
    assert.equal(effective.autoApprovePermissions.entryRevision, null);
    assert.deepEqual(effective.autoApprovePermissions.layers, {});
    assert.equal(effective.inactivityWarningSeconds.value, 300);
    assert.equal(effective.inactivityWarningSeconds.scope, "default");
    assert.equal(effective.inactivityWarningSeconds.entryRevision, null);
    assert.equal(effective.inactivity.source, "default");
  });

  it("ignores keys outside the two known settings", () => {
    const effective = resolveEffectiveSettings({ global: { future: 1 }, project: { other: true } });
    assert.deepEqual(Object.keys(effective).sort(), ["autoApprovePermissions", "busySendMode", "inactivity", "inactivityWarningSeconds", "logLevel", "promptHistory"]);
    assert.equal(effective.logLevel.value, "info");
    assert.equal(effective.logLevel.scope, "default");
    assert.equal(effective.logLevel.entryRevision, null);
    assert.deepEqual(effective.logLevel.layers, {});
  });
});

describe("effective settings precedence", () => {
  it("names the global layer and carries its content revision", () => {
    const effective = resolveEffectiveSettings({
      global: { autoApprovePermissions: "allowAll", inactivityWarningSeconds: 60 },
      project: {},
    });
    assert.equal(effective.autoApprovePermissions.value, "allowAll");
    assert.equal(effective.autoApprovePermissions.scope, "global");
    assert.equal(effective.autoApprovePermissions.entryRevision, settingsEntryRevision("autoApprovePermissions", "allowAll"));
    assert.equal(effective.autoApprovePermissions.layers.global?.revision, settingsEntryRevision("autoApprovePermissions", "allowAll"));
    assert.equal(effective.inactivityWarningSeconds.value, 60);
    assert.equal(effective.inactivityWarningSeconds.scope, "global");
    assert.equal(effective.inactivity.source, "configured");
  });

  it("a project whole-value entry replaces the global value and both layers stay inspectable", () => {
    const effective = resolveEffectiveSettings({
      global: { autoApprovePermissions: "allowAll", inactivityWarningSeconds: 60 },
      project: { autoApprovePermissions: "ask", inactivityWarningSeconds: 90 },
    });
    assert.equal(effective.autoApprovePermissions.value, "ask");
    assert.equal(effective.autoApprovePermissions.scope, "project");
    assert.equal(effective.autoApprovePermissions.layers.global?.value, "allowAll");
    assert.equal(effective.autoApprovePermissions.layers.project?.value, "ask");
    assert.equal(effective.autoApprovePermissions.entryRevision, settingsEntryRevision("autoApprovePermissions", "ask"));
    assert.equal(effective.inactivityWarningSeconds.value, 90);
    assert.equal(effective.inactivityWarningSeconds.scope, "project");
  });
});

describe("effective inactivity 0-vs-absent semantics", () => {
  it("a stored 0 is disabled, distinct from an absent key", () => {
    const disabled = resolveEffectiveSettings({ global: { inactivityWarningSeconds: 0 }, project: {} });
    assert.equal(disabled.inactivityWarningSeconds.value, 0);
    assert.equal(disabled.inactivityWarningSeconds.scope, "global");
    assert.deepEqual(disabled.inactivity.policy, { state: "disabled" });
    assert.equal(disabled.inactivity.source, "disabled-by-setting");

    const absent = resolveEffectiveSettings({ global: {}, project: {} });
    assert.equal(absent.inactivityWarningSeconds.value, 300);
    assert.equal(absent.inactivityWarningSeconds.scope, "default");
    assert.deepEqual(absent.inactivity.policy, { state: "enabled", thresholdSeconds: 300 });
  });

  it("a project 0 disables even when global configures a positive threshold", () => {
    const effective = resolveEffectiveSettings({
      global: { inactivityWarningSeconds: 60 },
      project: { inactivityWarningSeconds: 0 },
    });
    assert.equal(effective.inactivityWarningSeconds.value, 0);
    assert.equal(effective.inactivityWarningSeconds.scope, "project");
    assert.equal(effective.inactivity.source, "disabled-by-setting");
  });

  it("own-key presence (not truthiness) decides whether a layer defines the key", () => {
    const effective = resolveEffectiveSettings({
      global: { inactivityWarningSeconds: undefined },
      project: {},
    });
    assert.equal(effective.inactivityWarningSeconds.scope, "global");
    assert.equal(effective.inactivityWarningSeconds.entryRevision, settingsEntryRevision("inactivityWarningSeconds", undefined));
    assert.equal(effective.inactivityWarningSeconds.layers.global?.stored, undefined);
  });
});

describe("effective stored invalid values", () => {
  it("falls back to 300 s with the verbatim normalizeInactivitySetting diagnostic", () => {
    const effective = resolveEffectiveSettings({
      global: { inactivityWarningSeconds: "soon" },
      project: {},
    });
    assert.equal(effective.inactivityWarningSeconds.value, 300);
    assert.equal(effective.inactivityWarningSeconds.scope, "global");
    assert.match(effective.inactivityWarningSeconds.diagnostic ?? "", /schaltpult\.inactivityWarningSeconds/);
    assert.equal(effective.inactivity.source, "fallback");
    assert.equal(effective.inactivityWarningSeconds.layers.global?.stored, "soon");
    assert.equal(
      effective.inactivityWarningSeconds.entryRevision,
      settingsEntryRevision("inactivityWarningSeconds", "soon"),
    );
  });

  it("a negative stored value falls back to the default with a diagnostic", () => {
    const effective = resolveEffectiveSettings({ global: {}, project: { inactivityWarningSeconds: -5 } });
    assert.equal(effective.inactivityWarningSeconds.value, 300);
    assert.equal(effective.inactivityWarningSeconds.scope, "project");
    assert.match(effective.inactivityWarningSeconds.diagnostic ?? "", /must be >= 0/);
  });

  it("out-of-bound and fractional stored inactivity values fall back with a diagnostic", () => {
    for (const stored of [86_401, 3_000_000, 1.5]) {
      const effective = resolveEffectiveSettings({ global: { inactivityWarningSeconds: stored }, project: {} });
      assert.equal(effective.inactivityWarningSeconds.value, 300);
      assert.equal(effective.inactivity.source, "fallback");
      assert.match(effective.inactivityWarningSeconds.diagnostic ?? "", /integer between 0 and 86400/);
    }
  });

  it("an unknown stored approval falls back to ask, preserving the stored value", () => {
    const effective = resolveEffectiveSettings({ global: { autoApprovePermissions: "always" }, project: {} });
    assert.equal(effective.autoApprovePermissions.value, "ask");
    assert.equal(effective.autoApprovePermissions.scope, "global");
    assert.match(effective.autoApprovePermissions.diagnostic ?? "", /autoApprovePermissions/);
    assert.equal(effective.autoApprovePermissions.layers.global?.stored, "always");
  });
});

describe("busy-send default setting", () => {
  it("is unset by default: queue, scope default, no revision, projected with both flags", () => {
    const effective = resolveEffectiveSettings({ global: {}, project: {} });
    assert.equal(effective.busySendMode.value, "queue");
    assert.equal(effective.busySendMode.scope, "default");
    assert.equal(effective.busySendMode.entryRevision, null);
    assert.deepEqual(effective.busySendMode.layers, {});
    const projection = toSettingsProjection(effective);
    assert.deepEqual(projection.busySendMode, { value: "queue", scope: "default", entryRevision: null, layers: {} });
    assert.equal(sendNowDefaultOf(effective.busySendMode.value), false);
  });

  it("resolves valid global sendNow and a project queue override with revisions", () => {
    const globalOnly = resolveEffectiveSettings({ global: { busySendMode: "sendNow" }, project: {} });
    assert.equal(globalOnly.busySendMode.value, "sendNow");
    assert.equal(globalOnly.busySendMode.scope, "global");
    assert.equal(globalOnly.busySendMode.entryRevision, settingsEntryRevision("busySendMode", "sendNow"));
    assert.equal(sendNowDefaultOf(globalOnly.busySendMode.value), true);

    const overridden = resolveEffectiveSettings({
      global: { busySendMode: "sendNow" },
      project: { busySendMode: "queue" },
    });
    assert.equal(overridden.busySendMode.value, "queue");
    assert.equal(overridden.busySendMode.scope, "project");
    assert.equal(overridden.busySendMode.layers.global?.value, "sendNow");
    assert.equal(overridden.busySendMode.layers.project?.value, "queue");
    assert.equal(sendNowDefaultOf(overridden.busySendMode.value), false);
    const projection = toSettingsProjection(overridden);
    assert.equal(projection.busySendMode.value, "queue");
    assert.equal(projection.busySendMode.scope, "project");
    assert.equal(projection.busySendMode.layers.global?.value, "sendNow");
    assert.equal(projection.busySendMode.layers.project?.value, "queue");
  });

  it("falls back to queue with a diagnostic for an invalid stored value", () => {
    const effective = resolveEffectiveSettings({ global: { busySendMode: "always" }, project: {} });
    assert.equal(effective.busySendMode.value, "queue");
    assert.equal(effective.busySendMode.scope, "global");
    assert.match(effective.busySendMode.diagnostic ?? "", /settings\.busySendMode must be "queue" or "sendNow" — got "always"; using the default "queue"/);
    assert.equal(effective.busySendMode.layers.global?.stored, "always");
  });

  it("validates stored values for both layers", () => {
    assert.deepEqual(validateSettingValue("busySendMode", "queue"), { ok: true, value: "queue" });
    assert.deepEqual(validateSettingValue("busySendMode", "sendNow"), { ok: true, value: "sendNow" });
    const invalid = validateSettingValue("busySendMode", "now");
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.match(invalid.diagnostic, /settings\.busySendMode must be "queue" or "sendNow" — got "now"/);
  });
});

describe("effective settings revisions", () => {
  it("changes only when the stored content changes", () => {
    const first = resolveEffectiveSettings({ global: { autoApprovePermissions: "ask" }, project: {} });
    const second = resolveEffectiveSettings({ global: { autoApprovePermissions: "ask" }, project: {} });
    const third = resolveEffectiveSettings({ global: { autoApprovePermissions: "allowAll" }, project: {} });
    assert.equal(first.autoApprovePermissions.entryRevision, second.autoApprovePermissions.entryRevision);
    assert.notEqual(first.autoApprovePermissions.entryRevision, third.autoApprovePermissions.entryRevision);
  });
});


describe("logLevel resolution and scope metadata", () => {
  it("resolves every global logLevel value and carries its content revision", () => {
    for (const value of ["error", "warn", "info", "debug"] as const) {
      const effective = resolveEffectiveSettings({ global: { logLevel: value }, project: {} });
      assert.equal(effective.logLevel.value, value);
      assert.equal(effective.logLevel.scope, "global");
      assert.equal(effective.logLevel.entryRevision, settingsEntryRevision("logLevel", value));
      assert.equal(effective.logLevel.layers.global?.value, value);
      assert.equal(effective.logLevel.diagnostic, undefined);
    }
  });

  it("an invalid stored logLevel falls back to info with its diagnostic", () => {
    const effective = resolveEffectiveSettings({ global: { logLevel: "verbose" }, project: {} });
    assert.equal(effective.logLevel.value, "info");
    assert.equal(effective.logLevel.scope, "global");
    assert.match(effective.logLevel.diagnostic ?? "", /logLevel must be one of/);
    assert.equal(effective.logLevel.layers.global?.stored, "verbose");
    assert.equal(effective.logLevel.entryRevision, settingsEntryRevision("logLevel", "verbose"));
  });

  it("the projection includes logLevel with its layer revision", () => {
    const effective = resolveEffectiveSettings({ global: { logLevel: "warn" }, project: {} });
    const projection = toSettingsProjection(effective);
    assert.deepEqual(projection.logLevel, {
      value: "warn",
      scope: "global",
      entryRevision: settingsEntryRevision("logLevel", "warn"),
      layers: { global: { value: "warn", revision: settingsEntryRevision("logLevel", "warn") } },
    });
  });

  it("the global-only scope ignores a project logLevel layer silently", () => {
    const withGlobal = resolveEffectiveSettings({
      global: { logLevel: "debug" },
      project: { logLevel: "error" },
    });
    assert.equal(withGlobal.logLevel.value, "debug");
    assert.equal(withGlobal.logLevel.scope, "global");
    assert.equal(withGlobal.logLevel.layers.project, undefined);
    assert.equal(withGlobal.logLevel.diagnostic, undefined);

    const projectOnly = resolveEffectiveSettings({ global: {}, project: { logLevel: "error" } });
    assert.equal(projectOnly.logLevel.value, "info");
    assert.equal(projectOnly.logLevel.scope, "default");
    assert.deepEqual(projectOnly.logLevel.layers, {});
    assert.equal(projectOnly.logLevel.diagnostic, undefined);
  });

  it("the catalog lists logLevel as global-only and the other keys in both scopes", () => {
    assert.equal(SETTINGS_KEYS.includes("logLevel"), true);
    assert.equal(isSettingsKey("logLevel"), true);
    assert.equal(isSettingsKey("future"), false);
    assert.equal(settingAllowsScope("logLevel", "global"), true);
    assert.equal(settingAllowsScope("logLevel", "project"), false);
    for (const key of ["autoApprovePermissions", "inactivityWarningSeconds"] as const) {
      assert.equal(settingAllowsScope(key, "project"), true);
    }
  });
});
