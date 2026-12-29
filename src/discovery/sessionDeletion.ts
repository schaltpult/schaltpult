// Deletes one saved session at its agent: a short-lived connection of its own,
// because the listing's is closed once every page is read. The same gates,
// spawn and connect seams as the listing; never a chat's connection.
//
// A deletion cannot be undone, so the outcome says exactly what is known: after
// the request was sent, only the agent's answer proves what happened to it.

import type { AgentDefinition, CrashInfo, SpawnedAgent } from "../connection/spawnTypes.js";
import { createShortLivedAgent, createShortLivedAttempt } from "./shortLivedAgent.js";
import { negotiateProtocol } from "../protocol/negotiate.js";
import type { AcpPeer } from "../protocol/peer.js";
import { errorMessage } from "../util/errorMessage.js";
import { isRequestError, isSessionNotFound } from "../util/errors.js";
import { prefixLog } from "../util/log.js";
import { secretRedactor } from "../util/secretRedactor.js";
import { ANSWER_TIMEOUT_MS, NOT_ANSWERED, NOT_STARTED, START_TIMEOUT_MS } from "./agentTimeouts.js";
import type { DiscoveryDeps } from "./discoveryListing.js";

export type SessionDeletionOutcome =
  | { status: "deleted" }
  /** Nothing was sent. */
  | { status: "not-allowed" }
  | { status: "unsupported" }
  | { status: "auth-required" }
  /** Not deleted: the agent refused, or the request never left. */
  | { status: "failed"; detail: string }
  /** Sent, but no answer came. The session may be gone. */
  | { status: "unconfirmed"; detail: string };

export type SessionDeletionDeps = Omit<DiscoveryDeps, "onEvent">;

export type SessionDeletion = {
  /** A second call for a session whose deletion runs joins it. */
  run(request: { agentName: string; cwd: string; sessionId: string }, agentDefinition: AgentDefinition): Promise<SessionDeletionOutcome>;
  dispose(): Promise<void>;
};

class Ended extends Error {}

export function createSessionDeletion(deps: SessionDeletionDeps): SessionDeletion {
  const running = new Map<string, Promise<SessionDeletionOutcome>>();
  const ends = new Set<(reason: string) => void>();
  const terminations = new Set<Promise<void>>();
  let disposed = false;

  async function remove(
    { agentName, cwd, sessionId }: { agentName: string; cwd: string; sessionId: string },
    agentDefinition: AgentDefinition,
  ): Promise<SessionDeletionOutcome> {
    if (disposed || !deps.isTrusted() || !deps.hasConsent(agentName, agentDefinition)) return { status: "not-allowed" };
    const log = prefixLog(deps.log, `sessionDeletion[${agentName}]`);
    const redact = secretRedactor(agentDefinition);
    const abort = new AbortController();
    let end!: (reason: string) => void;
    const ended = new Promise<never>((_resolve, reject) => { end = reason => reject(new Ended(reason)); });
    // It can settle while nothing waits for it.
    ended.catch(() => {});
    ends.add(end);
    let current: { process: SpawnedAgent; connection?: { peer: AcpPeer; close(): void } } | undefined;
    let sent = false;

    const retire = (attempt: typeof current): Promise<void> => {
      if (attempt === undefined) return Promise.resolve();
      if (current === attempt) current = undefined;
      return createShortLivedAgent({
        process: attempt.process,
        ...(attempt.connection !== undefined ? { connection: attempt.connection } : {}),
        reason: "discovery",
        track(termination) {
          terminations.add(termination);
          const settled = (): void => { terminations.delete(termination); };
          void termination.then(settled, settled);
        },
        log,
      }).retire();
    };

    let timer = setTimeout(() => end(NOT_STARTED), deps.startTimeoutMs ?? START_TIMEOUT_MS);
    try {
      const negotiation = negotiateProtocol({
        protocol: agentDefinition.protocol,
        agentName,
        definition: agentDefinition,
        ...(deps.versionCache === undefined ? {} : { cache: deps.versionCache }),
        attempt(_version, negotiated) {
          let attempt: NonNullable<typeof current> | undefined;
          const died = (info?: Partial<CrashInfo>): void => {
            // The discarded v2 attempt of an `auto` definition ends on purpose.
            if (attempt === undefined || current !== attempt) return;
            const stderr = redact(info?.stderr ?? "").trim().slice(-500);
            end(`The agent stopped.${stderr === "" ? "" : ` ${stderr}`}`);
          };
          return createShortLivedAttempt({
            agentName,
            guard: () => {
              if (abort.signal.aborted) throw new Ended("Stopped.");
            },
            spawn: () => deps.spawnAgent(agentDefinition, cwd),
            redact,
            stderr: (line) => log.debug(line),
            onProcess: (process) => {
              attempt = { process };
              current = attempt;
            },
            exit: {
              onExitRejected: "terminal",
              crashCallbacks: false,
              terminal: died,
              exitWithoutComplete: died,
              // A process that never started has no exit to complete.
              exitError: (error) => {
                if (attempt !== undefined && current === attempt) end(redact(errorMessage(error)));
              },
            },
            connect: (child, name, negotiatedVersion) => deps.connect(child, name, negotiatedVersion),
            onConnection: (connection) => {
              if (attempt !== undefined) attempt.connection = connection;
            },
            initialize: (connection, negotiatedVersion) => deps.initialize(agentName, connection.peer, negotiatedVersion),
            discard: ({ process, connection }) => retire(attempt ?? { process, connection }),
            negotiated,
          });
        },
        log,
      });
      const { init } = await Promise.race([negotiation, ended]);
      const peer = current?.connection?.peer;
      if (peer?.deleteSession === undefined || !init.capabilities.sessionDelete) return { status: "unsupported" };
      clearTimeout(timer);
      timer = setTimeout(() => end(NOT_ANSWERED), deps.answerTimeoutMs ?? ANSWER_TIMEOUT_MS);
      sent = true;
      await Promise.race([peer.deleteSession(sessionId, abort.signal), ended]);
      log.info("the agent deleted a session");
      return { status: "deleted" };
    } catch (error) {
      // Not by prose: "login session has expired" is no proof, and local data goes.
      if (sent && isSessionNotFound(error, sessionId)) return { status: "deleted" };
      const detail = redact(errorMessage(error));
      log.error(`${sent ? "deletion" : "start"} failed: ${detail}`);
      if (deps.isAuthIntent(error)) return { status: "auth-required" };
      return { status: sent && !isRequestError(error) ? "unconfirmed" : "failed", detail };
    } finally {
      clearTimeout(timer);
      ends.delete(end);
      abort.abort();
      void retire(current);
    }
  }

  return {
    run(request, agentDefinition) {
      const key = `${request.agentName}\0${request.sessionId}`;
      const joined = running.get(key);
      if (joined !== undefined) return joined;
      const deletion = remove(request, agentDefinition).finally(() => { running.delete(key); });
      running.set(key, deletion);
      return deletion;
    },
    async dispose() {
      disposed = true;
      for (const end of [...ends]) end("Stopped.");
      await Promise.allSettled([...running.values()]);
      await Promise.allSettled([...terminations]);
    },
  };
}
