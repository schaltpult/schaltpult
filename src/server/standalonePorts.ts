// The standalone host's environment ports. Real spawn/transport/
// initialize/watchdog wiring over the shared pipeline — no stubs, no vscode.
// Ownership is acquired at spawn and released only on confirmed exit, so a
// later setup failure (transport/initialize) never strands a live process.

import { spawnAgent } from "../connection/spawn.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { connectTransport } from "../connection/transport.js";
import { client } from "@agentclientprotocol/sdk/unstable";
import { registerAgentRequestHandlers, SESSION_CAPABILITIES, type ClientProfile } from "../connection/connection.js";
import type { CapabilityRecord, InitializeResult } from "../connection/initializeTypes.js";
import { createV1Peer } from "../protocol/v1/peer.js";
import type { PermissionRules } from "../chat/permissionRules.js";
import { observePermissionRequests } from "../connection/rawPermissionRequests.js";
import { connectV2Agent } from "../protocol/v2/connect.js";
import { v2ClientProfile, type V2ClientProfile } from "../protocol/v2/initialize.js";
import { protocolOf } from "../protocol/peer.js";
import { initializeFailureOutcome, type ProtocolVersionCache } from "../protocol/negotiate.js";
import { negotiatedProtocolLabel } from "../presentation/protocolLabel.js";
import type { ChatConnection, ChatHooks } from "../chat/chatTypes.js";
import type { ConnectionIdentity } from "../domain/connectionIdentity.js";
import { registerSessionUpdateListener } from "../protocol/sessionUpdateListener.js";
import { createProcessOwnership, type ProcessOwnership } from "../host/processOwnership.js";
import type { HostAggregateDeps } from "../application/chatService.js";
import { chatMessagePort } from "../messages/chatPort.js";
import type { ProjectMessageCenters } from "./messageCenters.js";
import type { ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { createDiagnostics, type ChatDiagnosticInput, type Diagnostics } from "./diagnostics.js";
import { createTrafficStore, type TrafficStore } from "./traffic.js";
import { createAgentInfoStore, type AgentInfoStore } from "../discovery/agentInfoStore.js";
import { secretRedactor } from "../util/secretRedactor.js";
import { createInactivityWatchdogWiring, productionWatchdogPorts, type InactivityWiring } from "../host/inactivityWiring.js";
import type { WatchdogPorts } from "../host/turnWatchdog.js";
import { definingInactivityRaw, type EffectiveSettings } from "./settings.js";
import { sendNowDefaultOf } from "../domain/busySendMode.js";
import type { DurableAutoApproveSetting } from "../subagents/interactions.js";
import type { SlashCommandView, SessionOptionsView } from "../domain/acpProjection.js";
import { fieldsOf } from "../util/guards.js";
import type { Log } from "../util/log.js";

/** Truthful standalone client identity: packaged manifest name. */
export const BROWSER_CLIENT_NAME = "schaltpult-standalone-webapp";

/**
 * The single switch behind BOTH the advertised elicitation
 * capability and the settlement wrapper. Both modes ship together (never one
 * alone) after the serialized fixtures and the real-Chromium
 * gesture/blocked/completion evidence landed.
 */
export type BrowserElicitationSupport = { readonly form: boolean; readonly url: boolean };

export const BROWSER_ELICITATION_SUPPORT: BrowserElicitationSupport = Object.freeze({ form: true, url: true });

/**
 * Browser client profile: only delivered capabilities. A mode is advertised
 * exactly when its interaction can be constructed; with no enabled mode the
 * `elicitation` member is omitted entirely (the honest frame). `subagents` is
 * advertised only after every required gate is recorded; the
 * native VSIX default stays in `initializeConnection`.
 */
export function browserClientProfile(
  clientVersion: string,
  support: BrowserElicitationSupport = BROWSER_ELICITATION_SUPPORT,
): ClientProfile {
  const elicitation = {
    ...(support.form ? { form: {} } : {}),
    ...(support.url ? { url: {} } : {}),
  };
  return {
    clientInfo: { name: BROWSER_CLIENT_NAME, version: clientVersion },
    clientCapabilities: {
      ...(support.form || support.url ? { elicitation } : {}),
      session: SESSION_CAPABILITIES,
      subagents: {},
    },
  };
}

/** The v2 counterpart: like v1 it omits terminal sign-in, because this host has no terminal. */
export function browserV2ClientProfile(
  clientVersion: string,
  support: BrowserElicitationSupport = BROWSER_ELICITATION_SUPPORT,
): V2ClientProfile {
  return v2ClientProfile(BROWSER_CLIENT_NAME, clientVersion, support, { terminalAuth: false });
}

/** Version from the packaged manifest, walking up from the start directory. */
export async function resolveStandaloneClientVersion(startDir = process.cwd()): Promise<string> {
  let dir = startDir;
  for (let i = 0; i < 8; i++) {
    try {
      const parsed = fieldsOf(JSON.parse(await readFile(join(dir, "package.json"), "utf8")));
      if (parsed.name === "schaltpult" && typeof parsed.version === "string") return parsed.version;
    } catch { /* keep walking */ }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "0.0.0-unknown";
}

export type StandalonePorts = {
  ownership: ProcessOwnership;
  /** Runtime-owned diagnostics ring; observes only. */
  diagnostics: Diagnostics;
  /** Per-project, default-off captured traffic ring. */
  traffic: TrafficStore;
  /** Server-wide last agentInfo mirror; memory only. */
  agentInfo: AgentInfoStore;
  browserClientProfile(): ClientProfile;
  createHostDeps(agentName: string, projectId: string, chatId?: string): HostAggregateDeps;
  /** Re-derive one project's live inactivity threshold.
   * Scope filtering is the caller's job; a project with no wiring is a no-op. */
  refreshInactivity(projectId: string): void;
};

/** Durable session facts captured from the real initialize/options/
 * commands paths, written into the project's documents. */
export type SessionFactsPort = {
  initialized(projectId: string, agentName: string, capabilities: CapabilityRecord): void;
  sessionOptions(projectId: string, agentName: string, view: SessionOptionsView, spawnedFingerprint: string): void;
  sessionCommands(projectId: string, agentName: string, commands: SlashCommandView[]): void;
};

/**
 * Mode-aware settlement. Permission cards and sibling requests
 * are untouched. Root forms/URLs stay pending only while their mode is
 * supported; unknown modes always register, dismiss (freezing a cancelled
 * audit card) and resolve cancelled the moment they register — never a hang,
 * never a second response. Unconstructable forms are a visible Decline/Cancel
 * card, never auto-cancelled.
 *
 * A child-owned elicitation is supported exactly when its mode
 * is supported for roots — the browser answers it under its typed original
 * owner, so it waits for an explicit answer instead of being auto-cancelled.
 */
export function settleUnsupportedBrowserElicitations(
  aggregateHooks: ChatHooks,
  log: Log,
  support: BrowserElicitationSupport = BROWSER_ELICITATION_SUPPORT,
): ChatHooks {
  const declined = new Set<string>();
  // registerInteraction ids are the stringified wire id; the tracker key
  // mirrors that form (child ids ride the composite key).
  const declineKey = (requestId: string | number, childId?: string) => `${childId ?? ""}:${String(requestId)}`;
  return {
    ...aggregateHooks,
    registerInteraction(card) {
      aggregateHooks.registerInteraction(card);
      if (card.kind !== "elicitation") return;
      const childId = card.child?.childId;
      const supported = (card.mode === "form" && support.form) || (card.mode === "url" && support.url);
      if (supported) return;
      declined.add(declineKey(card.requestId, childId));
      aggregateHooks.dismissInteraction(
        card.requestId,
        card.child === undefined ? undefined : { childId: card.child.childId, idKind: card.child.idKind },
      );
      log.warn("standalone ports: unsupported browser elicitation settled cancelled");
    },
    trackAgentRequest(requestId, options, scope) {
      const tracked = aggregateHooks.trackAgentRequest(requestId, options, scope);
      if (declined.delete(declineKey(requestId, scope?.childId))) {
        tracked.resolveOnce({ kind: "cancelled" });
      }
      return tracked;
    },
  };
}

export function createStandalonePorts(deps: {
  log: Log;
  clientVersion: string;
  diagnostics?: Diagnostics;
  /** Injectable for tests and the browser harness. */
  traffic?: TrafficStore;
  /** Injectable so the composition root can read the same
   * store the report projects; defaults to a private in-memory instance. */
  agentInfo?: AgentInfoStore;
  /** Injectable support matrix (tests / the browser harness). */
  support?: BrowserElicitationSupport;
  /** The resolver-backed durable settings seam. Absent
   * only in hand-built ports that never construct chats with live policy. */
  settings?: { effective(projectId: string): EffectiveSettings };
  /** The user's "always allow" rules; absent = always ask. */
  permissionRules?: PermissionRules;
  /** Injected watchdog clock/timer (tests); production uses Date/setTimeout. */
  watchdogPorts?: () => WatchdogPorts;
  /** Durable session-fact sink (capabilities/options documents). */
  sessionFacts?: SessionFactsPort;
  /** The project's negotiated-version cache (same document slice). */
  protocolVersions?(projectId: string): ProtocolVersionCache | undefined;
  /** The per-project message centers: chats raise their record/crash/notice messages through them. */
  messages?: ProjectMessageCenters;
}): StandalonePorts {
  const ownership = createProcessOwnership({ log: deps.log });
  const diagnostics = deps.diagnostics ?? createDiagnostics();
  const traffic = deps.traffic ?? createTrafficStore({ log: deps.log });
  const agentInfo = deps.agentInfo ?? createAgentInfoStore();
  const support = deps.support ?? BROWSER_ELICITATION_SUPPORT;
  const profile = browserClientProfile(deps.clientVersion, support);
  const watchdogPorts = deps.watchdogPorts ?? productionWatchdogPorts;
  /** One wiring per project — refresh re-reads the effective threshold. */
  const inactivity = new Map<string, InactivityWiring>();
  function inactivityFor(projectId: string): InactivityWiring {
    let wiring = inactivity.get(projectId);
    if (wiring === undefined) {
      wiring = createInactivityWatchdogWiring({
        readSetting: () => {
          const source = deps.settings;
          return source === undefined ? undefined : definingInactivityRaw(source.effective(projectId));
        },
        ports: watchdogPorts,
        log: deps.log,
      });
      inactivity.set(projectId, wiring);
    }
    return wiring;
  }
  function approvalSetting(projectId: string): DurableAutoApproveSetting {
    const source = deps.settings;
    if (source === undefined) return { mode: "ask" };
    const resolved = source.effective(projectId).autoApprovePermissions;
    if (resolved.value !== "allowAll") return { mode: "ask" };
    return { mode: "allowAll", layer: resolved.scope === "project" ? "project" : "global" };
  }
  return {
    ownership,
    diagnostics,
    traffic,
    agentInfo,
    browserClientProfile: () => profile,
    refreshInactivity(projectId: string): void {
      inactivity.get(projectId)?.refresh();
    },
    createHostDeps(agentName: string, projectId: string, chatId?: string): HostAggregateDeps {
      const record = (input: ChatDiagnosticInput): void => {
        diagnostics.record(projectId, chatId === undefined ? input : { ...input, chatId });
      };
      let redact: (text: string) => string = text => text;
      let spawnedDefinitionProtocol: AgentDefinition["protocol"] = undefined;
      return {
        signInWithoutMethods: true,
        sendNowDefault: () => {
          const source = deps.settings;
          return source === undefined ? false : sendNowDefaultOf(source.effective(projectId).busySendMode.value);
        },
        spawnAgent(agentDefinition: AgentDefinition, cwd: string) {
          redact = secretRedactor(agentDefinition);
          // The original definition still carries `auto`; per-attempt
          // definitions are only for createConnection.
          spawnedDefinitionProtocol = agentDefinition.protocol;
          // The launch is recorded before spawn: a missing executable is
          // itself a launch failure the browser must be able to inspect.
          record({ kind: "launch", executable: agentDefinition.command, argCount: (agentDefinition.args ?? []).length, cwd });
          let spawned;
          try {
            spawned = spawnAgent(agentDefinition, cwd);
          } catch (error) {
            record({ kind: "error", outcome: "spawn-failed", detail: error instanceof Error ? error.message : String(error) });
            throw error;
          }
          // Acquire immediately; release only on confirmed exit — a failed
          // connect/initialize keeps the owner acquired until the aggregate's
          // teardown retires the tree.
          const owner = { kill: () => spawned.kill(), forceKill: () => spawned.forceKill() };
          ownership.acquire(owner);
          void spawned.exited.then(() => ownership.release(owner)).catch(() => ownership.release(owner));
          spawned.onStderrLine(line => record({ kind: "stderr", text: redact(line) }));
          spawned.onCrash(info => {
            record({
              kind: "crash",
              outcome: `exit code=${info.code === null ? "none" : info.code} signal=${info.signal ?? "none"}`,
              text: redact(info.stderr),
            });
            deps.log.debug(`standalone ports: agent crashed (code=${info.code} signal=${info.signal})`);
          });
          deps.log.info(`standalone ports: spawned agent (${agentDefinition.command})`);
          return spawned;
        },
        createConnection(
          child: ChildProcess,
          aggregateHooks: ChatHooks,
          identity: ConnectionIdentity,
          agentDefinition: AgentDefinition,
        ): ChatConnection {
          const hooks = settleUnsupportedBrowserElicitations(aggregateHooks, deps.log, support);
          if (protocolOf(agentDefinition) === 2) {
            return connectV2Agent({
              child,
              hooks,
              clientName: BROWSER_CLIENT_NAME,
              clientVersion: deps.clientVersion,
              profile: browserV2ClientProfile(deps.clientVersion, support),
              tap: traffic.tapFor(projectId, {
                kind: "chat",
                chatId: identity.chatId,
                generation: identity.generation,
              }),
              log: deps.log,
            });
          }
          const requests = observePermissionRequests(connectTransport(child, traffic.tapFor(projectId, {
            kind: "chat",
            chatId: identity.chatId,
            generation: identity.generation,
          })));
          const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: BROWSER_CLIENT_NAME }), hooks), hooks, {}, requests.take);
          const conn = app.connect(requests.stream);
          return {
            peer: createV1Peer(conn, profile, { clientVersion: deps.clientVersion }),
            close: error => conn.close(error),
          };
        },
        async initialize(peer, negotiated): Promise<InitializeResult> {
          try {
            const result = await peer.initialize();
            record({ kind: "lifecycle", outcome: "initialized" });
            // Every successful initialize names the negotiated version.
            if (negotiated !== undefined) {
              record({ kind: "handshake", outcome: "initialized", detail: negotiatedProtocolLabel(negotiated) });
            }
            // The last agentInfo per agentName, overwritten on
            // every successful initialize. In-memory only — never persisted.
            agentInfo.update(agentName, result.agentInfo);
            // The capability record survives restart in the document.
            deps.sessionFacts?.initialized(projectId, agentName, result.capabilities);
            return result;
          } catch (error) {
            // Missing executable / failed handshake stays inspectable even
            // though no chat ever registers.
            record({
              kind: "handshake",
              outcome: initializeFailureOutcome(spawnedDefinitionProtocol, negotiated, error),
              detail: redact(error instanceof Error ? error.message : String(error)),
            });
            throw error;
          }
        },
        // The chat's messages ride the project's center to every tab; the agent's full
        // (redacted) text is kept in a diagnostics entry that "Details" opens.
        ...(deps.messages === undefined
          ? {}
          : {
              messages: chatMessagePort(deps.messages.forProject(projectId), (outcome, detail, chatIdOf) =>
                diagnostics.record(projectId, { kind: "error", outcome, detail, chatId: chatIdOf })),
            }),
        // The aggregate redacts stderr/crash rows and agent error detail with the
        // same launch-secret redactor the diagnostics entries use (set at spawn).
        redact: text => redact(text),
        launchRedactor: () => redact,
        agentName,
        ...(deps.protocolVersions === undefined
          ? {}
          : { protocolVersions: deps.protocolVersions(projectId) }),
        // Read at request time so a settings flip or a
        // chat toggle applies to the next request only; the layer rides along.
        autoApproveSetting: () => approvalSetting(projectId),
        ...(deps.permissionRules === undefined ? {} : { permissionRules: deps.permissionRules.forChat(projectId, agentName) }),
        // The per-project, observe-only inactivity wiring.
        createWatchdog: inputs => inactivityFor(projectId).create(inputs),
        // Every session create/load/resume capture refreshes the cache.
        onSessionOptions: (view, spawnedFingerprint) => deps.sessionFacts?.sessionOptions(projectId, agentName, view, spawnedFingerprint),
        // Every advertised command list refreshes the cache.
        onCommands: commands => deps.sessionFacts?.sessionCommands(projectId, agentName, commands),
        log: deps.log,
      };
    },
  };
}
