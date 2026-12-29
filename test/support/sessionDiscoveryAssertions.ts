// 06-05: shared assertions over the compiled session-discovery harness — the
// agent row, label/icon readers, load-more row and history-store session ids.
import assert from "node:assert/strict";
import {
  createSessionDiscoveryHarness,
  type SessionDiscoveryHarness,
} from "./sessionDiscoveryHarness.js";
import { SESSION_TREE_COPY } from "../../src/sessionTree/model.js";

export async function activatedHarness(
  opts?: Parameters<typeof createSessionDiscoveryHarness>[0],
): Promise<SessionDiscoveryHarness> {
  const h = createSessionDiscoveryHarness(opts);
  h.activate();
  return h;
}

export function agentRowOf(h: SessionDiscoveryHarness) {
  const root = h.readRoot();
  assert.ok(root.length > 0, "catalog renders at least one agent row");
  const agent = root[0];
  assert.equal(agent.type, "agent");
  return agent;
}

/** The explicit user expansion path (onDidExpandElement — never getChildren). */
export async function expandAgent(h: SessionDiscoveryHarness) {
  const agent = agentRowOf(h);
  h.fireExpand(agent);
  await h.turn();
  return agent;
}

export const labelsOf = (h: SessionDiscoveryHarness): string[] =>
  h.readChildren(agentRowOf(h)).map((r) => r.label);
export const lastLabel = (h: SessionDiscoveryHarness): string | undefined => labelsOf(h).pop();
export const agentIcon = (h: SessionDiscoveryHarness): string => {
  const agent = agentRowOf(h);
  return h.provider.getTreeItem(agent).iconPath?.id ?? agent.icon;
};
export const loadMoreRow = (h: SessionDiscoveryHarness) =>
  h.readChildren(agentRowOf(h)).find((r) => r.label === SESSION_TREE_COPY.loadMore || r.label === SESSION_TREE_COPY.loadingMore);
export const historySessionIds = (h: SessionDiscoveryHarness): string[] =>
  ((h.store.get("schaltpult.history") as { entries: { sessionId: string }[] }).entries ?? [])
    .map((e) => e.sessionId);
export const greeting = (name: string) => ({
  protocolVersion: 1,
  agentInfo: { name, version: "1.2.3" },
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
});
