// The command-dispatcher boundary (messages refactor 3B, proposal section 4 item 2).
// Pure: no DOM, no vscode, no node. Both hosts run every intent/command handler
// through `runBoundary`:
//
//   - a handler may return `Result<T>` or a bare `Failure`; a failure goes to the
//     host's sink, which raises it through the MessageCenter with the right scope;
//   - a throw, or a rejected promise, is never silent: it goes to the sink as an
//     unexpected error (`internal.unexpected` plus a diagnostics entry);
//   - a handler that returns nothing, or a successful `Result`, is unchanged.
//
// Handlers are not converted yet: today they all return void.

import { CATALOG, messageTextUnchecked } from "./catalog.js";
import type { Failure } from "./failure.js";
import type { MessageCenter, RaiseOptions } from "./messageCenter.js";
import type { ClientMessageSink } from "./clientMessages.js";
import type { MessageCode, MessageScope, UserMessage } from "./model.js";
import { isObjectLike } from "../util/guards.js";

/** Where the boundary sends what a handler produced. Each host supplies one. */
export type BoundarySink = {
  /** A handler returned a failure. */
  failure(failure: Failure): void;
  /** A handler threw or rejected. */
  unexpected(error: unknown): void;
};

function isFailureShape(value: unknown): value is Failure {
  if (!isObjectLike(value)) return false;
  const code = value.code;
  return typeof code === "string" && Object.hasOwn(CATALOG, code);
}

/** The failure a handler returned: `{ ok: false, failure }`, a bare `Failure`, or none. */
export function failureOf(outcome: unknown): Failure | undefined {
  if (!isObjectLike(outcome)) return undefined;
  const record = outcome;
  if (record.ok === false) return isFailureShape(record.failure) ? record.failure : undefined;
  if ("ok" in record) return undefined;
  return isFailureShape(record) ? record : undefined;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return isObjectLike(value) && typeof value.then === "function";
}

function settle(outcome: unknown, sink: BoundarySink): void {
  const failure = failureOf(outcome);
  if (failure === undefined) return;
  try {
    sink.failure(failure);
  } catch (error) {
    reportUnexpected(error, sink);
  }
}

function reportUnexpected(error: unknown, sink: BoundarySink): void {
  try {
    sink.unexpected(error);
  } catch {
    // The sink is the last resort; a failure inside it has nowhere left to go.
  }
}

/**
 * Run one handler under the boundary. Returns a promise (that never rejects) only
 * when the handler's outcome was a promise, so a caller may await it.
 */
export function runBoundary(run: () => unknown, sink: BoundarySink): Promise<void> | undefined {
  let outcome: unknown;
  try {
    outcome = run();
  } catch (error) {
    reportUnexpected(error, sink);
    return undefined;
  }
  if (isThenable(outcome)) {
    return Promise.resolve(outcome).then(
      (value) => settle(value, sink),
      (error: unknown) => reportUnexpected(error, sink),
    );
  }
  settle(outcome, sink);
  return undefined;
}

/** `raise` with a runtime code: the typed overloads cannot see a runtime code/params pair. */
type RaiseAny = (code: MessageCode, scope: MessageScope, params?: unknown, opts?: RaiseOptions) => UserMessage | undefined;

/** Raise a runtime-coded message through the center; the single untyped-raise cast. */
export function raiseUnchecked(
  center: Pick<MessageCenter, "raise"> | Pick<ClientMessageSink, "raise">,
  code: MessageCode,
  scope: MessageScope,
  params?: unknown,
  opts?: RaiseOptions,
): UserMessage | undefined {
  const raise = center.raise as unknown as RaiseAny;
  return raise.call(center, code, scope, params, opts);
}

/** Raise a handler's failure through the center under `scope`. */
export function raiseFailure(
  center: Pick<MessageCenter, "raise">,
  failure: Failure,
  scope: MessageScope,
  opts: RaiseOptions = {},
): UserMessage | undefined {
  return raiseUnchecked(center, failure.code, failure.scope ?? scope, failure.params, {
    ...opts,
    ...(failure.key === undefined ? {} : { key: failure.key }),
    ...(failure.detail === undefined ? {} : { detail: failure.detail }),
  });
}

/** Raise `internal.unexpected` for an uncaught error. The error itself is never shown. */
export function raiseUnexpected(
  center: Pick<MessageCenter, "raise">,
  scope: MessageScope,
  opts: RaiseOptions = {},
): UserMessage | undefined {
  return raiseFailure(center, { code: "internal.unexpected" }, scope, opts);
}

/** The diagnostics text of a failure (its cause and its detail), or "" when it has none. */
export function failureDiagnosticText(failure: Failure): string {
  return [failure.cause === undefined ? undefined : errorSummary(failure.cause), failure.detail]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join(" | ");
}

/** One line of text for a log or diagnostics entry. */
export function errorSummary(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The catalog sentence for a failure (for a host with no center to raise it through). */
export function failureText(failure: Failure): string {
  return messageTextUnchecked(failure.code, failure.params);
}
