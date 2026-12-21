// QUICK-ABOUT-01: the About surface is built from packaged extension metadata.
// Pure-module coverage: no `vscode` mock, no filesystem reads for the metadata.

import assert from "node:assert";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import {
  LICENSE_FILE_CANDIDATES,
  MissingExtensionMetadataError,
  formatAboutDetail,
  readLicenseText,
  resolveAboutMetadata,
} from "../src/util/about.js";
import type { LicenseFileReader } from "../src/util/about.js";
import { MissingExtensionVersionError } from "../src/util/extensionVersion.js";

const repoPackage = JSON.parse(
  readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"),
) as Record<string, unknown>;

describe("resolveAboutMetadata", () => {
  it("returns display name, version, and license from package metadata", () => {
    const metadata = resolveAboutMetadata({
      packageJSON: { displayName: "Schaltpult", version: "1.2.3", license: "GPL-3.0-or-later" },
    });
    assert.deepStrictEqual(metadata, {
      displayName: "Schaltpult",
      version: "1.2.3",
      license: "GPL-3.0-or-later",
    });
  });

  it("resolves the repository manifest unchanged", () => {
    assert.deepStrictEqual(resolveAboutMetadata({ packageJSON: repoPackage }), {
      displayName: repoPackage.displayName,
      version: repoPackage.version,
      license: repoPackage.license,
    });
  });

  const invalidMetadata: Array<[string, unknown]> = [
    ["missing displayName", { version: "1.0.0", license: "MIT" }],
    ["empty displayName", { displayName: "", version: "1.0.0", license: "MIT" }],
    ["whitespace displayName", { displayName: "  ", version: "1.0.0", license: "MIT" }],
    ["numeric displayName", { displayName: 7, version: "1.0.0", license: "MIT" }],
    ["missing license", { displayName: "Schaltpult", version: "1.0.0" }],
    ["empty license", { displayName: "Schaltpult", version: "1.0.0", license: "" }],
    ["whitespace license", { displayName: "Schaltpult", version: "1.0.0", license: " \t" }],
    ["null license", { displayName: "Schaltpult", version: "1.0.0", license: null }],
  ];

  for (const [label, packageJSON] of invalidMetadata) {
    it(`throws MissingExtensionMetadataError for ${label}`, () => {
      assert.throws(
        () => resolveAboutMetadata({ packageJSON }),
        (error: unknown) => {
          assert.ok(error instanceof MissingExtensionMetadataError);
          assert.match(error.message, /cann?ot determine extension metadata/i);
          assert.match(error.message, /packageJSON/);
          return true;
        },
      );
    });
  }

  it("names the offending field in the error message", () => {
    assert.throws(
      () => resolveAboutMetadata({ packageJSON: { version: "1.0.0", license: "MIT" } }),
      (error: unknown) => {
        assert.ok(error instanceof MissingExtensionMetadataError);
        assert.match(error.message, /displayName/);
        return true;
      },
    );
    assert.throws(
      () => resolveAboutMetadata({ packageJSON: { displayName: "Schaltpult", version: "1.0.0" } }),
      (error: unknown) => {
        assert.ok(error instanceof MissingExtensionMetadataError);
        assert.match(error.message, /license/);
        return true;
      },
    );
  });

  it("propagates MissingExtensionVersionError for invalid version metadata", () => {
    assert.throws(
      () =>
        resolveAboutMetadata({
          packageJSON: { displayName: "Schaltpult", license: "MIT" },
        }),
      MissingExtensionVersionError,
    );
  });
});

describe("formatAboutDetail", () => {
  it("renders build version and license on separate lines", () => {
    assert.strictEqual(
      formatAboutDetail({ displayName: "Schaltpult", version: "1.2.3", license: "GPL-3.0-or-later" }),
      "Build 1.2.3\nLicense: GPL-3.0-or-later",
    );
  });
});

describe("readLicenseText", () => {
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

  it("probes LICENSE.txt before LICENSE and returns the first hit", async () => {
    assert.deepStrictEqual([...LICENSE_FILE_CANDIDATES], ["LICENSE.txt", "LICENSE"]);
    const requested: string[] = [];
    const read: LicenseFileReader = async (fileName) => {
      requested.push(fileName);
      return encode(`${fileName} text`);
    };
    const result = await readLicenseText(read);
    assert.deepStrictEqual(requested, ["LICENSE.txt"]);
    assert.deepStrictEqual(result, { fileName: "LICENSE.txt", text: "LICENSE.txt text" });
  });

  it("falls back to LICENSE when LICENSE.txt is absent", async () => {
    const requested: string[] = [];
    const read: LicenseFileReader = async (fileName) => {
      requested.push(fileName);
      return fileName === "LICENSE" ? encode("dev checkout license") : undefined;
    };
    const result = await readLicenseText(read);
    assert.deepStrictEqual(requested, ["LICENSE.txt", "LICENSE"]);
    assert.deepStrictEqual(result, { fileName: "LICENSE", text: "dev checkout license" });
  });

  it("returns undefined when no candidate is readable", async () => {
    const requested: string[] = [];
    const read: LicenseFileReader = async (fileName) => {
      requested.push(fileName);
      return undefined;
    };
    assert.strictEqual(await readLicenseText(read), undefined);
    assert.deepStrictEqual(requested, ["LICENSE.txt", "LICENSE"]);
  });

  it("decodes UTF-8 bytes back to the input text", async () => {
    const text = "GPL-3.0-or-later — Copyleft © 2026\nsecond line";
    const read: LicenseFileReader = async () => encode(text);
    const result = await readLicenseText(read);
    assert.strictEqual(result?.text, text);
  });

  it("propagates reader errors", async () => {
    const read: LicenseFileReader = async () => {
      throw new Error("read failed");
    };
    await assert.rejects(() => readLicenseText(read), /read failed/);
  });
});

describe("package.json About contribution", () => {
  const contributes = repoPackage.contributes as {
    commands?: Array<Record<string, unknown>>;
    menus?: Record<string, Array<Record<string, unknown>>>;
  };

  it("contributes the schaltpult.about command", () => {
    const command = (contributes.commands ?? []).find((entry) => entry.command === "schaltpult.about");
    assert.ok(command, "schaltpult.about must be contributed");
    assert.strictEqual(command.title, "Schaltpult: About");
  });

  it("adds schaltpult.about to the Agents pane overflow via view/title", () => {
    const items = contributes.menus?.["view/title"] ?? [];
    const entry = items.find((item) => item.command === "schaltpult.about");
    assert.ok(entry, "schaltpult.about must have a view/title menu entry");
    assert.strictEqual(entry.when, "view == schaltpult-sessions");
    assert.strictEqual(entry.group, "1_schaltpult", "a non-navigation group places the item in the '...' overflow");
  });
});
