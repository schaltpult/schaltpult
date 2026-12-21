import { spawn } from "node:child_process";
import type { AgentDefinition, ExitInfo, OwnedProcess } from "../connection/spawnTypes.js";
import { RetirementUnconfirmedError } from "./retirement.js";

/** Short absence observation cadence while a captured group is retiring. */
const ABSENCE_POLL_MS = 100;
/** Ordinary force-termination grace; unchanged outside shared shutdown budgets. */
const ESCALATION_MS = 5000;
const FORCE_SETTLE_MS = 1000;

export function launchPosix(agentDefinition: AgentDefinition, cwd: string, env: NodeJS.ProcessEnv): OwnedProcess {
  const child = spawn(agentDefinition.command, agentDefinition.args ?? [], {
    shell: false, cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = new Promise<ExitInfo>((resolve, reject) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", reject);
  });
  // Capture the original group; the root's exit does not surrender ownership.
  const group = child.pid;
  let retirement: Promise<void> | undefined;
  let settled = false;
  let resolveRetirement!: () => void;
  let rejectRetirement!: (error: unknown) => void;
  let absencePoll: NodeJS.Timeout | undefined;
  let escalation: NodeJS.Timeout | undefined;
  let forceDeadline: NodeJS.Timeout | undefined;
  let forced = false;

  function signal(sig: NodeJS.Signals | 0): boolean {
    if (group === undefined) return false;
    try {
      process.kill(-group, sig);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw error;
    }
  }

  function cleanup(): void {
    if (absencePoll !== undefined) { clearInterval(absencePoll); absencePoll = undefined; }
    if (escalation !== undefined) { clearTimeout(escalation); escalation = undefined; }
    if (forceDeadline !== undefined) { clearTimeout(forceDeadline); forceDeadline = undefined; }
    child.off("exit", checkAbsent);
  }

  function settle(error?: unknown): void {
    if (settled) return;
    settled = true;
    cleanup();
    if (error === undefined) resolveRetirement(); else rejectRetirement(error);
  }

  /** Rejection that does not prove the captured group is gone. */
  function settleUnconfirmed(reason: string, cause?: unknown): void {
    const detail = cause instanceof Error ? `: ${cause.message}` : "";
    settle(new RetirementUnconfirmedError(`${reason}${detail}`));
  }

  /** Publishes the one retirement completion before any signal so a reentrant
   * call joins it instead of starting a second retirement. */
  function publish(): Promise<void> {
    if (retirement) return retirement;
    retirement = new Promise<void>((yes, no) => { resolveRetirement = yes; rejectRetirement = no; });
    // Force returns void, so its caller may never await this completion.
    void retirement.catch(() => { /* observed by whoever awaits retirement; this only marks it handled */ });
    return retirement;
  }

  function checkAbsent(): void {
    try {
      if (!signal(0)) settle();
    } catch (error) { settleUnconfirmed(`cannot confirm absence of captured group ${group}`, error); }
  }

  function observeAfterForce(): void {
    checkAbsent();
    if (settled) return;
    absencePoll = setInterval(checkAbsent, ABSENCE_POLL_MS);
    child.on("exit", checkAbsent);
    forceDeadline = setTimeout(() => {
      settle(new RetirementUnconfirmedError(
        `unconfirmed force settlement: captured group ${group} still present after SIGKILL`,
      ));
    }, FORCE_SETTLE_MS);
  }

  function onEscalation(): void {
    if (settled) return;
    cleanup();
    try {
      if (!signal("SIGKILL")) { settle(); return; }
      observeAfterForce();
    } catch (error) { settleUnconfirmed(`cannot force captured group ${group}`, error); }
  }

  /** Immediate SIGKILL on the captured group; joins or starts the shared completion. */
  function force(): void {
    if (settled || forced) return;
    forced = true;
    // An ordinary retirement's poll/grace must not survive force or fire later.
    cleanup();
    try {
      if (!signal("SIGKILL")) { settle(); return; }
    } catch (error) { settleUnconfirmed(`cannot force captured group ${group}`, error); return; }
    observeAfterForce();
  }

  function kill(): Promise<void> {
    if (retirement) return retirement;
    const completion = publish();
    try {
      if (!signal("SIGTERM")) { settle(); return completion; }
    } catch (error) { settleUnconfirmed(`cannot retire captured group ${group}`, error); return completion; }
    checkAbsent();
    if (!settled) {
      // Referenced timers: an active retirement must keep the loop alive until
      // it settles; root exit alone is not evidence that the group is gone.
      absencePoll = setInterval(checkAbsent, ABSENCE_POLL_MS);
      escalation = setTimeout(onEscalation, ESCALATION_MS);
      child.on("exit", checkAbsent);
    }
    return completion;
  }

  function forceKill(): void {
    if (retirement) { force(); return; }
    publish();
    force();
  }

  return { child, exited, kill, forceKill };
}
