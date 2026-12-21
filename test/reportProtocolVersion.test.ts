// V8: report projection of the negotiated protocol. Every recorded negotiation
// carries its version (v1 included); absence means no record, never v1.

import assert from "node:assert/strict";
import { buildDebugReport } from "../src/util/debugReport.js";
import { buildStandaloneReport } from "../src/server/standaloneReport.js";

const AGENT_INFO = { legacy: { name: "legacy", version: "1.0" } };

function debugReport(protocolInfo?: unknown) {
  return buildDebugReport({
    platform: "linux",
    arch: "x64",
    pathDirs: [],
    workspaceFolders: [],
    configLayers: {},
    catalogEntries: [],
    agentInfo: AGENT_INFO,
    ...(protocolInfo === undefined ? {} : { protocolInfo }),
  });
}

function standaloneReport(agentInfo: unknown) {
  return buildStandaloneReport({
    server: { platform: "linux", arch: "x64", pathDirs: [], clientVersion: "1" },
    project: {
      projectId: "p",
      layers: {},
      catalogEntries: [],
      agentInfo,
    },
  });
}

describe("report protocol version (V8)", () => {
  it("a plain v1 record adds protocolVersion to the debug report", () => {
    assert.deepEqual(debugReport().agentInfo, AGENT_INFO);
    assert.deepEqual(
      debugReport({ legacy: { version: 1, fellBackFromV2: false } }).agentInfo,
      { legacy: { name: "legacy", version: "1.0", protocolVersion: 1 } },
    );
  });

  it("a v2 record adds protocolVersion; a fallback also adds the flag", () => {
    assert.deepEqual(
      debugReport({ legacy: { version: 2, fellBackFromV2: false } }).agentInfo,
      { legacy: { name: "legacy", version: "1.0", protocolVersion: 2 } },
    );
    assert.deepEqual(
      debugReport({ legacy: { version: 1, fellBackFromV2: true } }).agentInfo,
      { legacy: { name: "legacy", version: "1.0", protocolVersion: 1, fellBackFromV2: true } },
    );
  });

  it("garbage protocol info is ignored", () => {
    assert.deepEqual(
      debugReport({ legacy: { version: 9, fellBackFromV2: true } }).agentInfo,
      AGENT_INFO,
    );
  });

  it("the standalone report projects supplied facts and leaves unrecorded rows unchanged", () => {
    assert.deepEqual(
      standaloneReport({ legacy: { name: "legacy", version: "1.0" } }).project?.agentInfo,
      [{ agentName: "legacy", name: "legacy", version: "1.0" }],
    );
    assert.deepEqual(
      standaloneReport({
        legacy: { name: "legacy", version: "1.0", protocolVersion: 1 },
        modern: { name: "modern", version: "2.0", protocolVersion: 2 },
        old: { name: "old", version: "1.0", protocolVersion: 1, fellBackFromV2: true },
      }).project?.agentInfo,
      [
        { agentName: "legacy", name: "legacy", version: "1.0", protocolVersion: 1 },
        { agentName: "modern", name: "modern", version: "2.0", protocolVersion: 2 },
        { agentName: "old", name: "old", version: "1.0", protocolVersion: 1, fellBackFromV2: true },
      ],
    );
  });
});
