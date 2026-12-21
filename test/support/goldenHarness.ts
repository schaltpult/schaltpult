// Pieces the seeded golden suites (confirmation, publisher, stop flow, chat
// delivery) share: the PRNG that makes their sequences reproducible, the
// canonical-JSON hash that fingerprints a frame, the slot driver (bind and
// traffic barrier) and the sequence generator. Each suite keeps its own seed,
// scenarios and op builder and passes them in.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { FakeClient } from "./fakeRootChannel.js";

/** mulberry32: the golden fixtures were recorded with exactly this generator. */
export function makeRandom(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** `count` sequences; sequence `index` is seeded `seed + index * 7919` and runs scenario `index % scenarios.length`. */
export function generateSequences<Scenario, Op>(options: {
  count: number;
  seed: number;
  scenarios: readonly Scenario[];
  buildOps(scenario: Scenario, rand: () => number, index: number): Op[];
}): Array<{ scenario: Scenario; ops: Op[] }> {
  return Array.from({ length: options.count }, (_, index) => {
    const rand = makeRandom(options.seed + index * 7919);
    const scenario = options.scenarios[index % options.scenarios.length]!;
    return { scenario, ops: options.buildOps(scenario, rand, index) };
  });
}

/** Key-sorted JSON, so two equal values always serialize the same. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/** Bind a tab (reload-restore, or presenting `resumedToken`) and return its token and the frame index it began at. */
export async function bind(client: FakeClient, projectId: string, resumedToken?: string): Promise<{ token: string; from: number }> {
  const from = client.frames.length;
  client.send({
    command: "webview/ready",
    projectId,
    ...(resumedToken === undefined ? { reloadRestore: true } : { resumeToken: resumedToken }),
  });
  const resume = await client.waitFor(frame => frame.t === "tab/resume", "tab/resume", from);
  const token = typeof resume.token === "string" ? resume.token : "";
  assert.notEqual(token, "", "every bind mints or presents a token");
  return { token, from };
}

/** A read-only, claim-vs-bound frame: every dispatch ends with one, so the
 * step is quiescent before its record is taken. */
export async function barrier(
  state: { client: FakeClient; projectId: string; active: boolean },
  label: string,
): Promise<Record<string, unknown> | undefined> {
  if (!state.active) return undefined;
  const from = state.client.frames.length;
  state.client.send({ command: "traffic/read", projectId: state.projectId });
  return state.client.waitFor(frame => frame.t === "traffic", `barrier ${label}`, from);
}
