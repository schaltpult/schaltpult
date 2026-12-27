// Drives one real chat aggregate with host deps and reports the agent-authored
// rows it produced (stderr, crash, prompt-failure notice) for the redaction tests.
// The aggregate's process is a fake the test fires stderr/crash on; when the deps
// carry a real `spawnAgent` (a host's own), that is called too so the host builds
// its per-connection redactor exactly as in production, and its real child is
// killed in `finally` (a leaked child would keep mocha alive forever).

import { RequestError, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../../src/chat/chatAggregate.js";
import type { ChatAggregateDeps, OutEnvelope } from "../../src/chat/chatTypes.js";
import type { AgentDefinition, CrashInfo, SpawnedAgent } from "../../src/connection/spawnTypes.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import { noopLog } from "../../src/util/log.js";
import { createMockAgent } from "../mocks/agent.js";
import { connectMockAgent } from "./agentFixtures.js";

export type AgentRows = { stderr: string[]; crash: string[]; notices: string[]; redacted: string; settled: string[] };

function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function agentRowsUnder(options: {
  agentDefinition: AgentDefinition;
  /** Host deps (a host's createHostDeps result) or a bare `{ redact }`. */
  hostDeps: Partial<ChatAggregateDeps>;
  /** The text the "agent" writes to stderr, in its crash output and in its prompt error. */
  leak: string;
}): Promise<AgentRows> {
  const { agentDefinition, hostDeps, leak } = options;
  const stderrCbs: Array<(line: string) => void> = [];
  const crashCbs: Array<(info: CrashInfo) => void> = [];
  const fake = {
    child: {} as ChildProcess,
    mechanism: "posix" as const,
    exited: new Promise<never>(() => {}),
    kill: async () => {},
    forceKill() {},
    onStderrLine: (cb: (line: string) => void) => { stderrCbs.push(cb); },
    onCrash: (cb: (info: CrashInfo) => void) => { crashCbs.push(cb); },
  } satisfies SpawnedAgent;
  const real: SpawnedAgent[] = [];
  let call = 0;
  const responses: Array<(r: PromptResponse) => void> = [];
  const mock = createMockAgent({
    prompt: () => {
      call += 1;
      if (call === 1) return new Promise<PromptResponse>((resolve) => { responses.push(resolve); });
      throw new RequestError(-32602, `rejected: ${leak}`);
    },
  });
  const envelopes: OutEnvelope[] = [];
  const settled: string[] = [];
  const chat = createChatAggregate({
    agentDefinition,
    cwd: process.cwd(),
    chatId: "c",
    deps: {
      ...hostDeps,
      spawnAgent: (definition, cwd) => {
        // The host's own spawn (real child, redactor built from `definition`).
        if (hostDeps.spawnAgent !== undefined) real.push(hostDeps.spawnAgent(definition, cwd));
        return fake;
      },
      createConnection: connectMockAgent(mock),
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog,
      emit: (envelope) => { envelopes.push(envelope); },
      onStateChange: () => {},
    },
  });
  try {
    await chat.start();
    for (const cb of stderrCbs) cb(`stderr: ${leak}`);
    const turn = chat.prompt("first");
    await settle();
    chat.enqueuePrompt({ text: "will-fail" });
    responses[0]!({ stopReason: "end_turn" });
    await turn;
    for (let i = 0; i < 5; i += 1) await settle();
    // The same refusal of a message that a submission owns: one failed row, no notice.
    chat.enqueuePrompt({ text: "owned", owner: { settled: (_outcome, detail) => { if (detail?.reason !== undefined) settled.push(detail.reason); } } });
    for (let i = 0; i < 5; i += 1) await settle();
    for (const cb of crashCbs) cb({ code: 1, signal: null, stderr: `crashed: ${leak}` });
    await settle();
    const rows = chat.snapshot().items as Array<{ type: string; text?: string; subLine?: string }>;
    // A notice row is its headline plus the agent's own text (the attributed detail, 4A).
    const textsOf = (type: string): string[] => rows
      .filter((row) => row.type === type)
      .map((row) => [row.text ?? "", row.subLine ?? ""].filter((part) => part !== "").join(" "));
    return {
      stderr: textsOf("stderr"),
      crash: textsOf("crash"),
      notices: textsOf("notice"),
      redacted: chat.redactText(leak),
      settled,
    };
  } finally {
    await chat.close().catch(() => undefined);
    for (const child of real) await child.kill().catch(() => undefined);
  }
}
