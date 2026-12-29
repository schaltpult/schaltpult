// The activation record the composition root publishes for its tests: one
// activation's services plus the production settings/notification/terminal
// adapters tests drive directly. activate() resets the record at its start and
// deactivate() clears it after shutdown, so a disposed registry/channel/store
// graph is never retained across activations. Re-exported by extension.ts so
// the stable `__*ForTest` import path stays there.

import type { AcpPeer } from "../protocol/peer.js";
import type { InitializeResult } from "../connection/initializeTypes.js";
import type { AgentDefinition, SpawnedAgent } from "../connection/spawnTypes.js";
import type { AuthTerminal, TerminalLaunch } from "../connection/authFlow.js";
import type { ChatRegistry } from "../chat/chatRegistry.js";
import type { HistoryStore } from "../chat/historyStore.js";
import type { WorkspaceStateLike } from "../discovery/consent.js";
import type { DiscoveryListing } from "../discovery/discoveryListing.js";
import type { ProcessOwnership } from "../host/processOwnership.js";
import type { HostAggregateDeps } from "../application/chatService.js";
import type { DurableAutoApproveSetting } from "../subagents/interactions.js";
import type { LogChannels } from "../util/logging.js";
import type { Latchable } from "../storage/versionedWriter.js";

export type ActivationSpawnAdapters = {
  discovery(agentDefinition: AgentDefinition, cwd: string): SpawnedAgent;
  chat(agentName: string, agentDefinition: AgentDefinition, cwd: string): SpawnedAgent;
};

export type AttentionAdapter = (message: string, actions: readonly string[]) => Thenable<string | undefined>;
export type AuthTerminalAdapter = (launch: TerminalLaunch) => AuthTerminal;

export type ActivationSeams = {
  channels: LogChannels | undefined;
  registry: ChatRegistry | undefined;
  discovery: DiscoveryListing | undefined;
  ownership: ProcessOwnership | undefined;
  spawnAdapters: ActivationSpawnAdapters | undefined;
  historyStore: (HistoryStore & Latchable) | undefined;
  workspaceState: WorkspaceStateLike | undefined;
  chatInitialize: ((agentName: string, peer: AcpPeer) => Promise<InitializeResult>) | undefined;
  chatHostDeps: ((agentName: string) => HostAggregateDeps) | undefined;
  autoApproveSetting: () => DurableAutoApproveSetting;
  sendNowDefault: () => boolean;
  attentionAdapter: AttentionAdapter | undefined;
  authTerminalAdapter: AuthTerminalAdapter | undefined;
};

function defaults(): ActivationSeams {
  return {
    channels: undefined,
    registry: undefined,
    discovery: undefined,
    ownership: undefined,
    spawnAdapters: undefined,
    historyStore: undefined,
    workspaceState: undefined,
    chatInitialize: undefined,
    chatHostDeps: undefined,
    autoApproveSetting: () => ({ mode: "ask" }),
    sendNowDefault: () => false,
    attentionAdapter: undefined,
    authTerminalAdapter: undefined,
  };
}

let current: ActivationSeams = defaults();

/** Start of activate(): the previous activation's references are dropped. */
export function resetActivation(): void {
  current = defaults();
}

/** Publish the pieces of the running activation that have been constructed. */
export function recordActivation(partial: Partial<ActivationSeams>): void {
  Object.assign(current, partial);
}

export function seams(): ActivationSeams {
  return current;
}

/** Test seam: the channels created by the last activate() call. */
export function __logChannelsForTest(): LogChannels | undefined {
  return current.channels;
}

/** Test seam: the chat registry created by the last activate() call — the
 * populated deactivation adapter test registers real aggregates on it. */
export function __chatRegistryForTest(): ChatRegistry | undefined {
  return current.registry;
}

/** Test seam: the discovery listing created by the last activate() call. */
export function __discoveryForTest(): DiscoveryListing | undefined {
  return current.discovery;
}

/** Test seam: the activation-owned acquisition inventory. */
export function __processOwnershipForTest(): ProcessOwnership | undefined {
  return current.ownership;
}

/** Test seam: both production process acquisition adapters. */
export function __spawnAdaptersForTest(): ActivationSpawnAdapters | undefined {
  return current.spawnAdapters;
}

/** Test seam: the history store created by the last activate() call. */
export function __historyStoreForTest(): (HistoryStore & Latchable) | undefined {
  return current.historyStore;
}

/** Test seam: the chat-initialize hook for one agent, as a chat aggregate
 * calls it after its connection's initialize RPC. */
export function __chatInitializeForTest():
  | ((agentName: string, peer: AcpPeer) => Promise<InitializeResult>)
  | undefined {
  return current.chatInitialize;
}

/** Test seam: the per-chat host deps exactly as the chat application builds them
 * (one call per chat; its redactor follows that chat's launches). */
export function __chatHostDepsForTest(): ((agentName: string) => HostAggregateDeps) | undefined {
  return current.chatHostDeps;
}

/** Test seam: the workspaceState object backing the versioned stores. */
export function __workspaceStateForTest(): WorkspaceStateLike | undefined {
  return current.workspaceState;
}

/** Test seam: the public notification adapter from the last
 * activate() call — tests drive it against the vscode stub. */
export function __attentionAdapterForTest(): AttentionAdapter | undefined {
  return current.attentionAdapter;
}

/** Test seam: the autoApproveSetting adapter wired by the last activate()
 * call — reads through the real getConfiguration("schaltpult") section semantics. */
export function __autoApproveSettingForTest(): DurableAutoApproveSetting {
  return current.autoApproveSetting();
}

/** Test seam: the busy-send default wired by the last activate() call. */
export function __sendNowDefaultForTest(): boolean {
  return current.sendNowDefault();
}

/** Test seam: the auth terminal adapter wired by the last activate()
 * call — the real createTerminal/show reveal policy, driven directly. */
export function __authTerminalAdapterForTest(): AuthTerminalAdapter {
  const adapter = current.authTerminalAdapter;
  if (!adapter) throw new Error("activate() has not run");
  return adapter;
}
