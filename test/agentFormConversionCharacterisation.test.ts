// Characterisation of the agent definition each host writes for the same form
// values and stored entries: VS Code's literal form + planAgentWrite, and the
// web app's management form + the server save payload and store merge.

import assert from "node:assert/strict";
import {
  literalFormToAgentDefinition,
  planAgentWrite,
  type AgentLiteralFormValues,
  type ManagementFormValues,
} from "../src/discovery/agentConfig.js";
import { agentDefinitionFromValues } from "../src/webapp/features/configurationFeature.js";
import { validateAgentDefinitionSavePayload } from "../src/server/authority/payloads.js";
import {
  mergeAgentDefinitionSource,
  preserveStoredProtocol,
} from "../src/server/agentDefinitionStoreSupport.js";

type Case = {
  id: string;
  literal: AgentLiteralFormValues;
  management: ManagementFormValues;
  stored?: { source: Record<string, unknown> };
  vsCodeWritten: string;
  webStored: string;
  webWritten: string;
};

const CASES: Case[] = [
  {
    id: "create minimal",
    literal: { name: "agent", displayName: "", command: "agent", args: [] },
    management: { name: "agent", displayName: "", command: "agent", args: [], env: {}, protocol: "v1", hiddenOptions: [] },
    vsCodeWritten: '{"command":"agent"}',
    webStored: '{"command":"agent","args":[],"protocol":"v1"}',
    webWritten: '{"command":"agent","args":[],"protocol":"v1"}',
  },
  {
    id: "args and displayName",
    literal: { name: "agent", displayName: "Agent X", command: "agent", args: ["--a", ""] },
    management: { name: "agent", displayName: "Agent X", command: "agent", args: ["--a", ""], env: {}, protocol: "v1", hiddenOptions: [] },
    vsCodeWritten: '{"command":"agent","args":["--a",""],"displayName":"Agent X"}',
    webStored: '{"command":"agent","args":["--a",""],"displayName":"Agent X","protocol":"v1"}',
    webWritten: '{"command":"agent","args":["--a",""],"displayName":"Agent X","protocol":"v1"}',
  },
  {
    id: "web edits env protocol hiddenOptions",
    literal: { name: "agent", displayName: "", command: "agent", args: [] },
    management: { name: "agent", displayName: "", command: "agent", args: [], env: { API_KEY: "k", Z: "z" }, protocol: "v2", hiddenOptions: ["busy_prompt", "mode"] },
    vsCodeWritten: '{"command":"agent"}',
    webStored: '{"command":"agent","args":[],"env":{"API_KEY":"k","Z":"z"},"protocol":"v2","hiddenOptions":["busy_prompt","mode"]}',
    webWritten: '{"command":"agent","args":[],"env":{"API_KEY":"k","Z":"z"},"protocol":"v2","hiddenOptions":["busy_prompt","mode"]}',
  },
  {
    id: "stored present, forms omit env/protocol/hiddenOptions",
    literal: { name: "agent", displayName: "", command: "agent2", args: [] },
    management: { name: "agent", displayName: "", command: "agent2", args: [], env: {}, protocol: "v1", hiddenOptions: [] },
    stored: { source: { command: "old", args: ["--old"], env: { OLD: "1" }, protocol: "v2", hiddenOptions: ["mode"], extra: 1 } },
    vsCodeWritten: '{"command":"agent2","env":{"OLD":"1"},"protocol":"v2","hiddenOptions":["mode"]}',
    webStored: '{"command":"agent2","args":[],"protocol":"v1"}',
    webWritten: '{"command":"agent2","args":[],"protocol":"v1","extra":1}',
  },
  {
    id: "stored present, web edits all three",
    literal: { name: "agent", displayName: "N", command: "agent", args: ["x"] },
    management: { name: "agent", displayName: "N", command: "agent", args: ["x"], env: { NEW: "2" }, protocol: "auto", hiddenOptions: ["mode"] },
    stored: { source: { command: "old", args: ["--old"], env: { OLD: "1" }, protocol: "v2", hiddenOptions: ["busy_prompt"], extra: 1 } },
    vsCodeWritten: '{"command":"agent","args":["x"],"displayName":"N","env":{"OLD":"1"},"protocol":"v2","hiddenOptions":["busy_prompt"]}',
    webStored: '{"command":"agent","args":["x"],"env":{"NEW":"2"},"displayName":"N","protocol":"auto","hiddenOptions":["mode"]}',
    webWritten: '{"command":"agent","args":["x"],"env":{"NEW":"2"},"protocol":"auto","hiddenOptions":["mode"],"extra":1,"displayName":"N"}',
  },
  {
    id: "literal with explicit protocol and hiddenOptions",
    literal: { name: "agent", displayName: "", command: "agent", args: [], protocol: "auto", hiddenOptions: ["busy_prompt"] },
    management: { name: "agent", displayName: "", command: "agent", args: [], env: {}, protocol: "auto", hiddenOptions: ["busy_prompt"] },
    stored: { source: { command: "old", env: { OLD: "1" }, protocol: "v2", hiddenOptions: ["mode"] } },
    vsCodeWritten: '{"command":"agent","protocol":"auto","hiddenOptions":["busy_prompt"],"env":{"OLD":"1"}}',
    webStored: '{"command":"agent","args":[],"protocol":"auto","hiddenOptions":["busy_prompt"]}',
    webWritten: '{"command":"agent","protocol":"auto","hiddenOptions":["busy_prompt"],"args":[]}',
  },
  {
    id: "stored invalid protocol is not kept",
    literal: { name: "agent", displayName: "", command: "agent", args: [] },
    management: { name: "agent", displayName: "", command: "agent", args: [], env: {}, protocol: "v1", hiddenOptions: [] },
    stored: { source: { command: "old", protocol: "v3", env: { OLD: "1" }, hiddenOptions: ["mode"] } },
    vsCodeWritten: '{"command":"agent","env":{"OLD":"1"},"hiddenOptions":["mode"]}',
    webStored: '{"command":"agent","args":[],"protocol":"v1"}',
    webWritten: '{"command":"agent","protocol":"v1","args":[]}',
  },
];

describe("agent form conversion characterisation", () => {
  for (const c of CASES) {
    it(`writes the same definition bytes: ${c.id}`, () => {
      const inspection = c.stored === undefined ? { globalValue: {} } : { globalValue: { agent: c.stored.source } };
      const { merged } = planAgentWrite(inspection, "agent", literalFormToAgentDefinition(c.literal));
      assert.equal(JSON.stringify((merged as Record<string, unknown>).agent), c.vsCodeWritten, "VS Code written definition");

      const definition = agentDefinitionFromValues(c.management);
      const verdict = validateAgentDefinitionSavePayload({
        command: "configuration/agent-definition-save",
        projectId: "p1",
        tabId: "t1",
        scope: "project",
        name: "agent",
        agentDefinition: JSON.parse(JSON.stringify(definition)),
        expectedRevision: null,
      });
      assert.equal(verdict.ok, true);
      if (!verdict.ok) return;
      const stored = preserveStoredProtocol(c.stored?.source, verdict.payload.agentDefinition);
      const serialized = mergeAgentDefinitionSource(c.stored?.source, stored);
      assert.equal(JSON.stringify(stored), c.webStored, "web stored definition");
      assert.equal(JSON.stringify(serialized), c.webWritten, "web serialized entry");
    });
  }
});
