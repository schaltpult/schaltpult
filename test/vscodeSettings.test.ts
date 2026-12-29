// The extension host's settings key table matches the contributed settings in
// package.json, and its relative keys match the qualified prefix.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SETTING, SETTING_NAME, type SettingKey } from "../src/vscode/settings.js";
import { readContributedConfigKeys } from "../src/vscode/resetConfiguration.js";

describe("vscode settings key table", () => {
  const packageJSON = JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf8")) as unknown;

  it("lists exactly the contributed schaltpult.* settings, in one qualified table", () => {
    const contributed = readContributedConfigKeys(packageJSON)
      .map((info) => info.key)
      .filter((key) => key.startsWith("schaltpult."));
    assert.deepEqual(Object.values(SETTING).sort(), [...contributed].sort());
  });

  it("derives every relative key from its qualified key", () => {
    for (const key of Object.keys(SETTING) as SettingKey[]) {
      assert.equal(SETTING[key], `schaltpult.${SETTING_NAME[key]}`, key);
    }
  });
});
