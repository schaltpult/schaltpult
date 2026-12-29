// The host-armed Restart confirmation and recovery-card wire frames shared by
// the native panel and the standalone server. Each host keeps only its state lookup.

import type { RecoveryKind } from "../wire/protocol.js";

export type RestartFrameInput = {
  chatId: string;
  agentName: string;
  agentDisplayName: string;
  cwd: string;
  confirmRestart: boolean;
};

export function restartFrame(input: RestartFrameInput) {
  return {
    t: "restart" as const,
    chatId: input.chatId,
    agentName: input.agentName,
    agentDisplayName: input.agentDisplayName,
    cwd: input.cwd,
    ...(input.confirmRestart ? { confirmRestart: true as const } : {}),
  };
}

export type RecoveryFrameInput = {
  chatId: string;
  kind: RecoveryKind;
  agentName: string;
  agentDisplayName: string;
  cwd: string;
  confirmNewSession: boolean;
};

export function recoveryFrame(input: RecoveryFrameInput) {
  return {
    t: "recovery" as const,
    chatId: input.chatId,
    kind: input.kind,
    agentName: input.agentName,
    agentDisplayName: input.agentDisplayName,
    cwd: input.cwd,
    ...(input.confirmNewSession ? { confirmNewSession: true as const } : {}),
  };
}
