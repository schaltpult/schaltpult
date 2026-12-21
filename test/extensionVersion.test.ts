// FIX-10: the initialize frame must carry the packaged extension version, and
// the resolver must reject every invalid package-metadata shape loudly.

import assert from "node:assert";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { client } from "@agentclientprotocol/sdk/unstable";
import { initializeConnection } from "../src/connection/connection.js";
import {
  MissingExtensionVersionError,
  resolveClientVersion,
  type ExtensionDescriptor,
} from "../src/util/extensionVersion.js";
import { createMockAgent } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";

const repoPackage = JSON.parse(
  readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"),
) as { version: string };

describe("resolveClientVersion", () => {
  it("returns the repository package.json version", () => {
    assert.strictEqual(resolveClientVersion({ packageJSON: repoPackage }), repoPackage.version);
  });

  it("returns a valid synthetic version unchanged", () => {
    assert.strictEqual(resolveClientVersion({ packageJSON: { version: "9.9.9" } }), "9.9.9");
  });

  const invalid: Array<[string, ExtensionDescriptor]> = [
    ["missing packageJSON", {}],
    ["null packageJSON", { packageJSON: null }],
    ["empty packageJSON object", { packageJSON: {} }],
    ["empty version", { packageJSON: { version: "" } }],
    ["whitespace version", { packageJSON: { version: "   " } }],
    ["numeric version", { packageJSON: { version: 7 } }],
    ["null version", { packageJSON: { version: null } }],
    ["non-object packageJSON", { packageJSON: "9.9.9" }],
  ];

  for (const [label, extension] of invalid) {
    it(`throws MissingExtensionVersionError for ${label}`, () => {
      assert.throws(
        () => resolveClientVersion(extension),
        (error: unknown) => {
          assert.ok(error instanceof MissingExtensionVersionError);
          assert.match(error.message, /extension version/);
          assert.match(error.message, /context\.extension\.packageJSON\.version/);
          return true;
        },
      );
    });
  }
});

describe("initialize advertises the resolved client version", () => {
  it("sends the repository package.json version on the initialize frame", async () => {
    const version = resolveClientVersion({ packageJSON: repoPackage });
    const mock = createMockAgent();
    const conn = client({ name: "vscode-schaltpult" }).connect(mock.app);
    await initializeConnection(conn, { logLine: () => {} }, version);
    const frame = mock.received.initialize[0];
    assert.strictEqual(frame.clientInfo?.version, repoPackage.version);
    assert.strictEqual(frame.clientInfo?.name, "vscode-schaltpult");
    conn.close();
  });

  it("keeps the client name stable for a synthetic version", async () => {
    const mock = createMockAgent();
    const conn = client({ name: "vscode-schaltpult" }).connect(mock.app);
    await initializeConnection(conn, { logLine: () => {} }, TEST_CLIENT_VERSION);
    const frame = mock.received.initialize[0];
    assert.strictEqual(frame.clientInfo?.version, TEST_CLIENT_VERSION);
    assert.strictEqual(frame.clientInfo?.name, "vscode-schaltpult");
    conn.close();
  });
});
