import { Readable, Writable } from 'node:stream';
import { appendFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agent, methods, ndJsonStream, type AgentConnection } from '@agentclientprotocol/sdk/unstable';

// 56-02: the child-subagent evidence fixture. A real ACP agent whose root turn
// announces nested children over `subagent_update` and streams child-addressed
// text, so the browser host projects real child rows from real associations.
// Every session handler appends one marker line, so a test can prove that a
// navigation path made zero ACP calls (SUB-05 / SUB-14 zero-RPC rule).
// 56-04 adds the live-child triggers: child:stream:N, child:usage,
// child:retitle, child:dirs, child:image and child:idle:<title>. A prompt
// prefixed with `hold ` waits for the release file before any update, so a
// test can select the child first and observe the stream while it is displayed.
// 56-05 adds child:many:N (nested and idle branches for disclosure/grouping),
// child:permission (two child requests parked until the release token, then
// settled by a confirmed-cancelled idle announcement) and
// child:permission:root (one child request plus one root request) and
// child:permission:one (a single parked child request, one clean rollup).
// 56-06 adds child:form (a child-owned form elicitation answered by the
// browser and recorded by outcome), child:url (a child-owned URL elicitation
// recording the outcome and its completion) and child:ids (two children whose
// permission requests carry a numeric `1` and a string `"1"` JSON-RPC id; the
// ids are written by the fixture, never through the SDK allocator).
// 56-07 adds child:hold / child:hold:end (a child runs until a session/cancel
// for its own session arrives, then reports cancelled / finished idle),
// child:grant:<array|string|boolean|none|absent> (the cancel capability
// announced in that shape), child:episode (a second observed work episode with
// a fresh grant) and child:request (one parked child request whose settled
// outcome is recorded — the root-close retirement evidence).
// 56-08 adds child:message (one directed report, a same-id replacement, a
// chunk append, conflicting references, an unannounced sender and a
// child-to-child message on the root transcript) and child:states /
// child:step (one work-state discriminator per follow-up prompt).
// 56-09 adds the restore capability modes and the crash trigger:
// SUB_RESUME=1 advertises sessionCapabilities.resume, SUB_LOAD=1 advertises
// loadSession. SUB_RESTORE selects the restore answer: ok (replay the
// researcher with a fresh message id), fail (announce + one staged chunk + a
// fresh child request, then a JSON-RPC error), children (the first attempt
// fails, the second announces the previous child session under a different
// parent) and empty (succeed without replaying anything). child:recovery
// announces three children with and without content; child:crash exits the
// agent so the lifecycle crashes and the explicit root reconnect is offered.
// 56-11 adds the browser child-continuation fixtures: child:tool (a child
// tool call with an in-project and an outside-project stored location, a
// small raw input, a capped raw output and an available plus a truncated
// diff), child:tool:late (an earlier call, then a child cwd patch and a
// relative-location call) and child:tool:permission (a parked child
// permission card carrying one stored location). SUB_CAPS advertises the
// prompt capabilities (comma list of image,audio,embedded; default embedded)
// and every prompt records its block identities as `prompt-blocks <json>`.
// 56-14 adds child:workload:<children>:<items>: the phase-sized workload —
// ten children with one depth-three nested branch, 500 items streamed into the
// selected child with interleaved sibling chunks, then two idle/rebuilt
// children. Markers bracket the phases so a test can measure switches while
// the streams are live and prove no ACP navigation happened.

const MARKER = process.env.SUB_MARKER ?? process.env.UPLOAD_MARKER;
const mark = (line: string): void => {
  if (MARKER !== undefined) {
    try { appendFileSync(MARKER, `${line}\n`); } catch { /* markers are best-effort evidence */ }
  }
};

// 56-11: the spawned agent's cwd is the project directory; stored locations
// are reported relative to it (an absolute in-project path and an absolute
// outside path prove the host containment, never a client path).
const PROJECT = process.cwd();
const INSIDE_LOCATION = join(PROJECT, 'src', 'inside.ts');
const OUTSIDE_LOCATION = join(dirname(PROJECT), 'outside.txt');
const LATE_CWD = join(PROJECT, 'late');
const PERMISSION_LOCATION = join(PROJECT, 'src', 'permitted.ts');
const CAPTURED_OLD = 'old captured line';
const CAPTURED_NEW = 'new captured line';
const RAW_INPUT = '{"path":"src/inside.ts"}';
const RAW_OUTPUT_OVER_CAP = 'x'.repeat(110_000);
const TRUNCATED_DIFF_NEW = 'y'.repeat(110_000);

/** 56-11: the prompt capability profile, from the agent definition env. */
const capsFromEnv = (): Record<string, boolean> => {
  const raw = process.env.SUB_CAPS;
  const names = raw === undefined ? ['embedded'] : raw.split(',').map(name => name.trim()).filter(name => name.length > 0);
  return {
    image: names.includes('image'),
    audio: names.includes('audio'),
    embeddedContext: names.includes('embedded'),
  };
};

type PromptBlock = {
  type: string;
  mimeType?: string;
  data?: string;
  text?: string;
  resource?: { uri?: string; text?: string; mimeType?: string; blob?: string };
};

/** Block identity only: the type, an optional mime and a length. */
const describeBlock = (block: PromptBlock): Record<string, string | number> => {
  const described: Record<string, string | number> = { type: block.type };
  const mimeType = block.mimeType ?? block.resource?.mimeType;
  if (typeof mimeType === 'string') described.mimeType = mimeType;
  if (typeof block.data === 'string') described.dataLength = block.data.length;
  if (typeof block.text === 'string') described.textLength = block.text.length;
  if (typeof block.resource?.text === 'string') described.textLength = block.resource.text.length;
  return described;
};

// 56-08: the work-state walk position. `child:states` starts it at running;
// every `child:step` prompt advances exactly ONE discriminator.
let stateStep = 0;

// 56-09: the restore capability and answer modes.
const RESTORE_MODE = process.env.SUB_RESTORE ?? 'ok';
const RESUME_CAPABILITY = process.env.SUB_RESUME === '1';
const LOAD_CAPABILITY = process.env.SUB_LOAD === '1';
let restoreAttempt = 0;
/** 56-09: the different parent a coincident child id is re-announced under. */
const RESTORED_PARENT_SESSION = 'smoke-restored-parent';

// Fixed raw session ids: the host mints its own opaque childIds, so a frame
// carrying these strings as ids would be a leak the tests can detect.
const ROOT_SESSION = 'smoke-root';
const RESEARCHER_SESSION = 'smoke-child-researcher';
const READER_SESSION = 'smoke-child-reader';
const SILENT_SESSION = 'smoke-child-silent';
const GHOST_SESSION = 'smoke-child-ghost';

// 56-05: the nested-overview shape. Planner→Reader→Editor is a running depth-3
// chain; Scribe and Archivist are idle children of Planner (one `Inactive
// subagents (2)` group); Wanderer is an idle child of the root.
const MANY_CHILDREN = [
  { session: 'smoke-many-planner', title: 'Planner', parent: ROOT_SESSION, idle: false },
  { session: 'smoke-many-reader', title: 'Reader', parent: 'smoke-many-planner', idle: false },
  { session: 'smoke-many-editor', title: 'Editor', parent: 'smoke-many-reader', idle: false },
  { session: 'smoke-many-scribe', title: 'Scribe', parent: 'smoke-many-planner', idle: true },
  { session: 'smoke-many-archivist', title: 'Archivist', parent: 'smoke-many-planner', idle: true },
  { session: 'smoke-many-wanderer', title: 'Wanderer', parent: ROOT_SESSION, idle: true },
] as const;

const PERMISSION_OPTIONS = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
] as const;

// 56-06: one required string field, so an accepted form answer must carry it.
const CHILD_FORM_SCHEMA = {
  type: 'object',
  properties: { note: { type: 'string', title: 'Note' } },
  required: ['note'],
} as const;

// A real 1x1 PNG: the ingress sniffs magic bytes and reads the IHDR dimensions.
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
// Non-image bytes behind an image mime type: the shipped refusal placeholder.
const NOT_AN_IMAGE = Buffer.from('this is not an image at all', 'utf8').toString('base64');

const RELEASE = process.env.UPLOAD_RELEASE;
const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 100));
/** 56-07: the observable pending window between a child cancel and its idle —
 * long enough for a slow browser round-trip to see `Cancelling…`. */
const pendingWindow = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 400));
/** 56-07: the observable idle gap between two work episodes — the strip must
 * be seen without its control before the fresh grant arrives. */
const episodeGap = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 800));

/** A release token is consumed (removed) so the next held prompt waits again. */
async function waitForRelease(): Promise<void> {
  if (RELEASE === undefined) return;
  while (!existsSync(RELEASE)) await new Promise<void>(resolve => setTimeout(resolve, 20));
  try { rmSync(RELEASE, { force: true }); } catch { /* a lost token only re-waits */ }
}

let connection: AgentConnection;

// 56-09: module-level restore helpers (the session/load and session/resume
// handlers run outside a prompt, so the prompt-local closures cannot serve).
type RestoreUpdate = Record<string, unknown>;
const notifyUpdate = (update: RestoreUpdate, to: string): Promise<unknown> =>
  connection.client.notify(methods.client.session.update, { sessionId: to, update });
const announceRestored = (
  parent: string,
  child: string,
  title: string,
  state: Record<string, unknown>,
  capabilities: Record<string, unknown> | null = { cancel: {} },
): Promise<unknown> =>
  notifyUpdate({
    sessionUpdate: 'subagent_update',
    sessionId: child,
    title,
    state,
    ...(capabilities !== null ? { capabilities } : {}),
  }, parent);
const streamRestored = (to: string, value: string, messageId?: string): Promise<unknown> =>
  notifyUpdate({
    sessionUpdate: 'agent_message_chunk',
    ...(messageId !== undefined ? { messageId } : {}),
    content: { type: 'text', text: value },
  }, to);
const requestRestorePermission = (childSessionId: string, toolCallId: string): Promise<{ outcome: { outcome: string } }> =>
  connection.client.request(methods.client.session.requestPermission, {
    sessionId: childSessionId,
    toolCall: { toolCallId, title: 'Restore request' },
    options: [...PERMISSION_OPTIONS],
  } as never) as Promise<{ outcome: { outcome: string } }>;

/** 56-09: one restore answer per SUB_RESTORE mode. A thrown error becomes the
 * JSON-RPC error the host rolls back on; frames announced before it stay
 * staged (and are discarded by the host on rollback). */
async function restoreSession(sessionId: string): Promise<unknown> {
  restoreAttempt += 1;
  const attempt = restoreAttempt;
  if (RESTORE_MODE === 'empty') {
    mark(`restore:empty:${attempt}`);
    return {};
  }
  if (RESTORE_MODE === 'ok') {
    await announceRestored(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'running' });
    await streamRestored(RESEARCHER_SESSION, `restored child content ${attempt}`, `restore-child-${attempt}`);
    mark(`restore:ok:${attempt}`);
    return {};
  }
  if (RESTORE_MODE === 'children' && attempt > 1) {
    // T-56-25: the previous child session id re-announced under a DIFFERENT
    // parent after the failed load — a coincident id must never merge with,
    // clear or revive the pinned request-only context.
    await announceRestored(sessionId, RESTORED_PARENT_SESSION, 'Restored parent', { state: 'running' }, null);
    await announceRestored(RESTORED_PARENT_SESSION, RESEARCHER_SESSION, 'Researcher', { state: 'running' });
    const request = requestRestorePermission(RESEARCHER_SESSION, `restore-child-request-${attempt}`);
    void request
      .then(outcome => mark(`restore-answer:${outcome.outcome.outcome}`))
      .catch(() => mark('restore-answer:connection-closed'));
    mark(`restore:children:${attempt}`);
    return {};
  }
  // fail, and the first `children` attempt: a staged fresh observation plus a
  // fresh child request on an announced ancestor, then the restore error.
  await announceRestored(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'running' });
  // No message id: a failed load cannot tell this pre-response observation
  // from a replay, so the approved rollback discards it (SUB-11 AC-14).
  await streamRestored(RESEARCHER_SESSION, `staged child text ${attempt}`);
  const request = requestRestorePermission(RESEARCHER_SESSION, `restore-request-${attempt}`);
  void request
    .then(outcome => mark(`restore-request-outcome:${outcome.outcome.outcome}`))
    .catch(() => mark('restore-request-outcome:connection-closed'));
  mark(`restore:request:${attempt}`);
  await pause();
  mark(`restore:fail:${attempt}`);
  throw new Error(`restore failed (${attempt})`);
}

/**
 * 56-06: write one JSON-RPC request with an exact id instead of letting the
 * SDK allocate one, so a numeric `1` and a string `"1"` can coexist. The
 * pending-response slot is the SDK's own map, so the answer still settles the
 * agent-side promise exactly once.
 */
type RawConnection = {
  pendingResponses: Map<string | number, { resolve(value: unknown): void; reject(error: unknown): void }>;
  sendMessage(message: unknown): Promise<void>;
};
function rawRequest(id: string | number, params: unknown): Promise<unknown> {
  const raw = (connection.client as unknown as { cx: { connection: RawConnection } }).cx.connection;
  const response = new Promise<unknown>((resolve, reject) => {
    raw.pendingResponses.set(id, { resolve, reject });
  });
  // The rejection is observed at the awaiting site; keep Node's unhandled
  // rejection guard from killing the fixture in the window before it is.
  response.catch(() => {});
  void raw.sendMessage({ jsonrpc: '2.0', id, method: 'session/request_permission', params });
  return response;
}

/** 56-07: session/cancel waiters, one per held child session. Every cancel
 * notification is marked once with its target session id. */
const cancelled = new Map<string, () => void>();
function awaitCancel(sessionId: string): Promise<void> {
  return new Promise<void>(resolve => cancelled.set(sessionId, resolve));
}

const app = agent({ name: 'subagent-smoke' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, async ({ params }) => {
    mark('initialize');
    // 56-15 (T-56-43): record the exact clientCapabilities the host sent, so
    // the capability claim is proven from the agent side.
    try {
      mark(`initialize-caps ${JSON.stringify((params as { clientCapabilities?: unknown }).clientCapabilities ?? null)}`);
    } catch { /* markers are best-effort evidence */ }
    // 56-09: the restore capabilities are opt-in through the agent definition env, so a
    // test owns which restore path (resume, load or none) is reachable.
    const sessionCapabilities: Record<string, unknown> = {};
    if (RESUME_CAPABILITY) sessionCapabilities.resume = {};
    // 56-11: byte sends need an advertised prompt capability profile.
    const agentCapabilities: Record<string, unknown> = { promptCapabilities: capsFromEnv() };
    if (Object.keys(sessionCapabilities).length > 0) agentCapabilities.sessionCapabilities = sessionCapabilities;
    if (LOAD_CAPABILITY) agentCapabilities.loadSession = true;
    return { protocolVersion: 1, agentCapabilities, agentInfo: { name: 'subagent-smoke', version: '1' }, authMethods: [] };
  })
  .onRequest(methods.agent.session.new, async () => {
    mark('session-new');
    return { sessionId: ROOT_SESSION };
  })
  .onRequest(methods.agent.session.load, async ({ params: { sessionId } }) => {
    mark(`session-load:${sessionId}`);
    return restoreSession(sessionId);
  })
  .onRequest(methods.agent.session.resume, async ({ params: { sessionId } }) => {
    mark(`session-resume:${sessionId}`);
    return restoreSession(sessionId);
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId, prompt } }) => {
    const raw = prompt.filter(block => block.type === 'text').map(block => block.type === 'text' ? block.text : '').join(' ');
    mark(`prompt-start:${raw.slice(0, 40)}`);
    mark(`prompt-blocks ${JSON.stringify(prompt.map(block => describeBlock(block as PromptBlock)))}`);
    const held = raw.startsWith('hold ');
    if (held) {
      mark('prompt-hold');
      await waitForRelease();
    }
    const text = held ? raw.slice('hold '.length) : raw;
    const notify = (update: Record<string, unknown>, to = sessionId): Promise<unknown> =>
      connection.client.notify(methods.client.session.update, { sessionId: to, update });
    const text_ = (to: string, value: string): Promise<unknown> =>
      notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } }, to);
    // Distinct messageIds start a fresh run, so each chunk is one append op.
    const chunk = (to: string, value: string, messageId: string): Promise<unknown> =>
      notify({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: value } }, to);
    const usage = (to: string, used: number, size: number, cost?: { amount: number; currency: string }): Promise<unknown> =>
      notify({
        sessionUpdate: 'usage_update',
        used,
        size,
        ...(cost !== undefined ? { cost } : {}),
      }, to);
    const image = (to: string, data: string): Promise<unknown> =>
      notify({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'image', data, mimeType: 'image/png' },
      }, to);
    // 56-07: `capabilities` is the whole field — null announces the child with
    // NO grant at all (a non-grant, never an upgrade).
    const announce = (
      to: string,
      childSessionId: string,
      title: string | null,
      state: Record<string, unknown>,
      capabilities: Record<string, unknown> | null = { cancel: {} },
    ): Promise<unknown> =>
      notify({
        sessionUpdate: 'subagent_update',
        sessionId: childSessionId,
        title,
        state,
        ...(capabilities !== null ? { capabilities } : {}),
      }, to);
    const running = { state: 'running' };
    const requestPermission = (to: string, toolCallId: string, title: string): Promise<{ outcome: { outcome: string } }> =>
      connection.client.request(methods.client.session.requestPermission, {
        sessionId: to,
        toolCall: { toolCallId, title },
        options: [...PERMISSION_OPTIONS],
      } as never) as Promise<{ outcome: { outcome: string } }>;
    const requestElicitation = (sessionId: string, params: Record<string, unknown>): Promise<unknown> =>
      connection.client.request(methods.client.elicitation.create, { sessionId, ...params } as never);
    // 56-11: the child's own tool call — every body below is agent-reported
    // text the host captures; no path or body is ever client-supplied.
    const toolCall = (to: string, update: Record<string, unknown>): Promise<unknown> =>
      notify({ sessionUpdate: 'tool_call', ...update }, to);

    if (text.includes('child:tool:permission')) {
      // 56-11: one child permission card carrying a stored location, parked
      // until the test releases it (the confirmed-cancelled idle settles it).
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      mark('child-permission:Researcher');
      const request = connection.client.request(methods.client.session.requestPermission, {
        sessionId: RESEARCHER_SESSION,
        toolCall: {
          toolCallId: 'smoke-child-permission-tool',
          title: 'Edit the permitted file',
          locations: [{ path: PERMISSION_LOCATION, line: 7 }],
        },
        options: [...PERMISSION_OPTIONS],
      } as never) as Promise<{ outcome: { outcome: string } }>;
      await waitForRelease();
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'idle', stopReason: 'cancelled' });
      mark('child-permission:settled');
      mark(`child-permission-answer:${(await request).outcome.outcome}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:tool:late')) {
      // 56-11: an earlier call under the inherited cwd, then a child cwd
      // patch and a relative-location call. The earlier receipt must never be
      // retargeted by the later directory change.
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await toolCall(RESEARCHER_SESSION, {
        toolCallId: 'smoke-child-tool',
        title: 'Read the inside file',
        kind: 'read',
        status: 'completed',
        locations: [{ path: INSIDE_LOCATION, line: 3 }],
      });
      mark('child-tool:early');
      await pause();
      await notify({
        sessionUpdate: 'subagent_update',
        sessionId: RESEARCHER_SESSION,
        cwd: LATE_CWD,
      }, sessionId);
      mark('child-tool:late-cwd');
      await pause();
      await toolCall(RESEARCHER_SESSION, {
        toolCallId: 'smoke-child-late-tool',
        title: 'Read the late file',
        kind: 'read',
        status: 'completed',
        locations: [{ path: 'notes.txt', line: 2 }],
      });
      mark('child-tool:late');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:tool:relative-late')) {
      // BH-9: an earlier RELATIVE call under the inherited cwd, then a child
      // cwd patch and a later relative call, so both rows resolve against
      // their own receipt-time directory.
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await toolCall(RESEARCHER_SESSION, {
        toolCallId: 'smoke-child-relative-tool',
        title: 'Read the early relative file',
        kind: 'read',
        status: 'completed',
        locations: [{ path: 'src/inside.ts', line: 3 }],
      });
      mark('child-tool:relative-early');
      await pause();
      await notify({
        sessionUpdate: 'subagent_update',
        sessionId: RESEARCHER_SESSION,
        cwd: LATE_CWD,
      }, sessionId);
      mark('child-tool:relative-late-cwd');
      await pause();
      await toolCall(RESEARCHER_SESSION, {
        toolCallId: 'smoke-child-relative-late-tool',
        title: 'Read the late relative file',
        kind: 'read',
        status: 'completed',
        locations: [{ path: 'notes.txt', line: 2 }],
      });
      mark('child-tool:relative-late');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:tool:live-relative-late')) {
      // BH-9 live append: the child is announced and waits for the test to
      // display it before its tool calls append; the early relative call
      // precedes the cwd patch.
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await waitForRelease();
      await toolCall(RESEARCHER_SESSION, {
        toolCallId: 'smoke-child-live-tool',
        title: 'Read the live early relative file',
        kind: 'read',
        status: 'completed',
        locations: [{ path: 'src/inside.ts', line: 3 }],
      });
      mark('child-tool:live-early');
      await pause();
      await notify({
        sessionUpdate: 'subagent_update',
        sessionId: RESEARCHER_SESSION,
        cwd: LATE_CWD,
      }, sessionId);
      mark('child-tool:live-cwd');
      await pause();
      await toolCall(RESEARCHER_SESSION, {
        toolCallId: 'smoke-child-live-late-tool',
        title: 'Read the live late relative file',
        kind: 'read',
        status: 'completed',
        locations: [{ path: 'notes.txt', line: 2 }],
      });
      mark('child-tool:live-late');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:tool')) {
      // 56-11: the child's inspectable tool row. Two stored locations (one
      // contained, one outside the project), a small raw input, a raw output
      // over the capture cap, one available and one truncated diff. A
      // locations-only sibling proves the displayed-scope item projection, and
      // a root-owned tool call proves the child view never reaches it.
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await toolCall(sessionId, {
        toolCallId: 'smoke-root-tool',
        title: 'Root-only tool',
        kind: 'read',
        status: 'completed',
        rawInput: 'root raw input',
        rawOutput: 'root raw output',
      });
      await toolCall(RESEARCHER_SESSION, {
        toolCallId: 'smoke-child-tool',
        title: 'Edit the inside file',
        kind: 'edit',
        status: 'completed',
        locations: [
          { path: INSIDE_LOCATION, line: 3 },
          { path: OUTSIDE_LOCATION, line: 1 },
        ],
        content: [
          { type: 'diff', path: 'src/inside.ts', oldText: CAPTURED_OLD, newText: CAPTURED_NEW },
          { type: 'diff', path: 'src/truncated.ts', oldText: null, newText: TRUNCATED_DIFF_NEW },
        ],
        rawInput: RAW_INPUT,
        rawOutput: RAW_OUTPUT_OVER_CAP,
      });
      await toolCall(RESEARCHER_SESSION, {
        toolCallId: 'smoke-child-only',
        title: 'Child-only locations',
        kind: 'read',
        status: 'completed',
        locations: [{ path: INSIDE_LOCATION, line: 1 }],
      });
      mark('child-tool:ready');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }

    if (text.includes('child:hold')) {
      // 56-07: the child runs until a session/cancel names ITS session. The
      // idle it then reports is the only cancellation evidence the host gets:
      // child:hold reports cancelled, child:hold:end reports an ordinary finish.
      const stopReason = text.includes('child:hold:end') ? 'end_turn' : 'cancelled';
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await awaitCancel(RESEARCHER_SESSION);
      // 56-07: the idle follows the cancel after a real gap, so the pending
      // state is observable as its own host fact.
      await pendingWindow();
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'idle', stopReason });
      mark(`child-hold-idle:${stopReason}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:grant:')) {
      const mode = text.split('child:grant:')[1]!.trim().split(/\s+/)[0] ?? 'none';
      // The child is announced WITHOUT a grant first, so every mode below is an
      // upgrade attempt on a non-granted member. `none`/`absent` stay valid
      // wire shapes (null / no capabilities); array, string and boolean are
      // sent verbatim and the host wire schema rejects them (no grant either).
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running, null);
      mark('child-announced:Researcher');
      if (mode !== 'absent') {
        const cancel: unknown = mode === 'array' ? [] : mode === 'string' ? 'yes' : mode === 'boolean' ? true : null;
        await notify({
          sessionUpdate: 'subagent_update',
          sessionId: RESEARCHER_SESSION,
          title: 'Researcher',
          state: running,
          capabilities: { cancel },
        }, sessionId);
      }
      mark(`child-grant:${mode}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:episode')) {
      // 56-07: two observed work episodes, each with its own fresh grant.
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await awaitCancel(RESEARCHER_SESSION);
      await pendingWindow();
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'idle', stopReason: 'cancelled' });
      mark('child-episode:1');
      await episodeGap();
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-episode:2');
      await awaitCancel(RESEARCHER_SESSION);
      await pendingWindow();
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'idle', stopReason: 'cancelled' });
      mark('child-episode:3');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:crash')) {
      // 56-09: exit after the selection has time to land, so the crash (and
      // the explicit root reconnect offer) happens while the child is shown.
      mark('child-crash');
      setTimeout(() => process.exit(1), 700);
      await new Promise<void>(() => {});
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:recovery')) {
      // 56-09: three retained children — Researcher can be replayed, Reader
      // has content that may stay un-replayed (historical banner) and Silent
      // has no content at all (the unavailable empty state).
      await announceRestored(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      await streamRestored(RESEARCHER_SESSION, 'researcher work', 'recovery-researcher-1');
      await announceRestored(sessionId, READER_SESSION, 'Reader', running);
      await streamRestored(READER_SESSION, 'reader work', 'recovery-reader-1');
      await announceRestored(sessionId, SILENT_SESSION, 'Silent', running);
      mark('child-announced:Researcher');
      mark('child-announced:Reader');
      mark('child-announced:Silent');
      mark('child-recovery:ready');
      await notifyUpdate({ sessionUpdate: 'agent_message_chunk', messageId: 'recovery-root-1', content: { type: 'text', text: 'Recovery children announced.' } }, sessionId);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:request')) {
      // 56-07: one child request parked until the host settles it (answer or
      // root retirement) — the agent-side outcome is recorded exactly once.
      await pause();
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      mark('child-request:Researcher');
      try {
        const outcome = await requestPermission(RESEARCHER_SESSION, 'smoke-child-request', 'Child request');
        mark(`child-request-outcome:${outcome.outcome.outcome}`);
      } catch {
        mark('child-request-outcome:connection-closed');
      }
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:message')) {
      // 56-08 (SUB-10): one directed report from an announced child, then a
      // same-id whole-message replacement, a chunk append, conflicting
      // references, an unannounced sender and a child↔child exchange on the
      // ROOT transcript. Participant ids are raw session ids; the host builds
      // every label and resolves links against its live tree.
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      await announce(sessionId, READER_SESSION, 'Reader', running);
      mark('child-announced:Researcher');
      mark('child-announced:Reader');
      const report = (value: Record<string, unknown>): Promise<unknown> =>
        notify({ sessionUpdate: 'session_message', ...value }, sessionId);
      const base = {
        messageId: 'smoke-dm-1',
        senderSessionId: RESEARCHER_SESSION,
        recipientSessionId: sessionId,
        senderMessageId: 'smoke-sender-message',
        recipientMessageId: 'smoke-recipient-message',
      };
      await report({ ...base, content: [{ type: 'text', text: 'Researcher report' }] });
      mark('child-message:upsert');
      await pause();
      await report({ ...base, content: [{ type: 'text', text: 'Researcher report v2' }] });
      mark('child-message:replace');
      await pause();
      await notify({
        sessionUpdate: 'session_message_chunk',
        messageId: 'smoke-dm-1',
        content: { type: 'text', text: ' (appended)' },
      }, sessionId);
      mark('child-message:chunk');
      await pause();
      await report({
        messageId: 'smoke-dm-conflict',
        senderSessionId: RESEARCHER_SESSION,
        recipientSessionId: sessionId,
        senderMessageId: 'smoke-shared-reference',
        recipientMessageId: 'smoke-shared-reference',
        content: [{ type: 'text', text: 'Conflicting references' }],
      });
      await report({
        messageId: 'smoke-dm-unknown',
        senderSessionId: GHOST_SESSION,
        recipientSessionId: sessionId,
        senderMessageId: 'smoke-ghost-message',
        recipientMessageId: 'smoke-root-message',
        content: [{ type: 'text', text: 'Unannounced report' }],
      });
      await report({
        messageId: 'smoke-dm-peer',
        senderSessionId: RESEARCHER_SESSION,
        recipientSessionId: READER_SESSION,
        senderMessageId: 'smoke-peer-message',
        recipientMessageId: 'smoke-peer-reply',
        content: [{ type: 'text', text: 'Peer report' }],
      });
      // A root→child report on the CHILD's own transcript: the counterpart row
      // there links back to the root through child/select (zero RPCs).
      await notify({
        sessionUpdate: 'session_message',
        messageId: 'smoke-dm-child',
        senderSessionId: sessionId,
        recipientSessionId: RESEARCHER_SESSION,
        senderMessageId: 'smoke-root-note',
        recipientMessageId: 'smoke-child-note',
        content: [{ type: 'text', text: 'Root note to the researcher' }],
      }, RESEARCHER_SESSION);
      mark('child-message:done');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:states')) {
      // 56-08 (SUB-07, AC-12): the work-state walk starts at running; each
      // `child:step` prompt advances one discriminator so the test owns timing.
      stateStep = 0;
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      mark('child-states:0:running');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:step')) {
      stateStep += 1;
      const child = (state: Record<string, unknown>): Promise<unknown> =>
        notify({ sessionUpdate: 'subagent_update', sessionId: RESEARCHER_SESSION, state }, sessionId);
      switch (stateStep) {
        case 1:
          await child({ state: 'requires_action' });
          mark('child-states:1:requires_action');
          break;
        case 2:
          await child({ state: 'idle', stopReason: 'end_turn' });
          mark('child-states:2:idle-end_turn');
          break;
        case 3:
          await child({ state: 'idle', stopReason: 'error' });
          mark('child-states:3:idle-error');
          break;
        case 4:
          await child({ state: 'idle', stopReason: 'cancelled' });
          mark('child-states:4:idle-cancelled');
          break;
        case 5:
          await child({ state: 'idle', stopReason: 'max_tokens' });
          mark('child-states:5:idle-max_tokens');
          break;
        case 6:
          // A late stream chunk after a confirmed idle: content flows, the
          // work state must stay idle.
          await chunk(RESEARCHER_SESSION, 'late child chunk', 'smoke-child-late');
          mark('child-states:6:late-stream');
          break;
        case 7:
          await child({ state: 'unknown' });
          mark('child-states:7:unknown');
          break;
        case 8:
          // Unrecognized discriminator: stored verbatim, labeled "Unrecognized".
          await child({ state: 'paused' });
          mark('child-states:8:unrecognized');
          break;
        case 9:
          await child({ state: 'idle', stopReason: 'exploded' });
          mark('child-states:9:idle-unrecognized-reason');
          break;
        case 10:
          // Cleared state: current work is unconfirmed, never idle/cancelled.
          await notify({ sessionUpdate: 'subagent_update', sessionId: RESEARCHER_SESSION, state: null }, sessionId);
          mark('child-states:10:cleared');
          break;
        default:
          // A sibling's idle and a late chunk: neither may fabricate a child
          // transition for the researched child.
          await announce(sessionId, SILENT_SESSION, 'Silent', { state: 'idle', stopReason: 'end_turn' });
          await chunk(RESEARCHER_SESSION, 'late chunk after clear', 'smoke-child-late-two');
          mark('child-states:11:sibling-idle-and-late-stream');
          break;
      }
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:reference')) {
      // A plan kept in a file, and a root tool call that names the
      // child session and one session this chat does not know.
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      await text_(RESEARCHER_SESSION, 'child stream one');
      await notify({
        sessionUpdate: 'plan_update',
        plan: { type: 'markdown', planId: 'plan-1', content: '# Ship it\n\n- one\n- two', path: 'docs/plans/ship-it.md' },
      }, sessionId);
      await toolCall(sessionId, {
        toolCallId: 'smoke-reference',
        title: 'Ask the researcher',
        kind: 'other',
        status: 'in_progress',
        content: [{ type: 'session', sessionId: RESEARCHER_SESSION }, { type: 'session', sessionId: 'elsewhere' }],
      });
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:announce')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await text_(RESEARCHER_SESSION, 'child stream one');
      await text_(sessionId, 'Root stream one.');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:nested:hold')) {
      // 56-07: both children run; cancelling the ancestor idles only itself.
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await announce(RESEARCHER_SESSION, READER_SESSION, 'Reader', running);
      mark('child-announced:Reader');
      await awaitCancel(RESEARCHER_SESSION);
      await pendingWindow();
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'idle', stopReason: 'cancelled' });
      mark('child-nested-idle:Researcher');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:nested')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await announce(RESEARCHER_SESSION, READER_SESSION, 'Reader', running);
      mark('child-announced:Reader');
      await text_(READER_SESSION, 'child stream one');
      await text_(sessionId, 'Root stream one.');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:many:')) {
      const requested = Number(text.split('child:many:')[1]!.trim().split(/\s+/)[0]);
      const count = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 6;
      const extra = Math.max(0, count - MANY_CHILDREN.length);
      const children = [
        ...MANY_CHILDREN.slice(0, Math.min(count, MANY_CHILDREN.length)),
        ...Array.from({ length: extra }, (_, i) => ({
          session: `smoke-many-extra-${i + 1}`,
          title: `Extra ${i + 1}`,
          parent: ROOT_SESSION,
          idle: false,
        })),
      ];
      for (const child of children) {
        await announce(child.parent, child.session, child.title, running);
        if (child.idle) {
          // The whole-subtree-inactive predicate needs a confirmed idle outcome.
          await announce(child.parent, child.session, child.title, { state: 'idle', stopReason: 'end_turn' });
        }
        mark(`child-announced:${child.title}`);
      }
      await text_(sessionId, 'Many children announced.');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:workload:')) {
      // 56-14 (G-CLOSEOUT): the phase-sized workload. Counts are bounded so a
      // caller cannot turn one prompt into an unbounded run.
      const spec = (text.split('child:workload:')[1] ?? '').trim().split(/\s+/)[0] ?? '';
      const [rawChildren, rawItems] = spec.split(':');
      const clamp = (raw: string | undefined, fallback: number, min: number, max: number): number => {
        const value = Number(raw);
        return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
      };
      const childrenCount = clamp(rawChildren, 10, 1, 24);
      const items = clamp(rawItems, 500, 1, 2000);
      const prefix = 'smoke-workload-';
      const sessions = Array.from({ length: childrenCount }, (_, i) => `${prefix}${i + 1}`);
      const titles = Array.from({ length: childrenCount }, (_, i) =>
        i === 0 ? 'Planner' : i === 1 ? 'Reader' : i === 2 ? 'Editor' : `Worker ${i - 2}`);
      // Planner is a depth-1 child; Reader (depth 2) and Editor (depth 3) form
      // the one nested branch; every remaining child hangs off the root, so the
      // projected depths are 1, 2, 3 and 1.
      const parentOf = (index: number): string =>
        index === 0 ? sessionId : index === 1 ? sessions[0]! : index === 2 ? sessions[1]! : sessionId;
      for (let i = 0; i < childrenCount; i += 1) {
        await announce(parentOf(i), sessions[i]!, titles[i]!, running);
        mark(`child-announced:${titles[i]}`);
      }
      mark(`child-workload:announced:${childrenCount}`);
      mark('child-workload:streaming');
      for (let i = 1; i <= items; i += 1) {
        await chunk(sessions[0]!, `workload item ${i}`, `workload-message-${i}`);
        if (childrenCount > 1 && i % 10 === 0) {
          const sibling = sessions[1 + ((i / 10) % (childrenCount - 1))]!;
          await chunk(sibling, `interleaved sibling ${i}`, `interleaved-${i}`);
        }
        // Pace the stream so the workload is observably live while a test
        // measures switches; the pause is agent behaviour, not a test sleep.
        if (i % 50 === 0) await pause();
      }
      // Two children retire and two fresh children are announced, so the tree
      // keeps growing while every earlier row stays addressable.
      if (childrenCount >= 5) {
        await announce(sessionId, sessions[3]!, titles[3]!, { state: 'idle', stopReason: 'end_turn' });
        await announce(sessionId, sessions[4]!, titles[4]!, { state: 'idle', stopReason: 'end_turn' });
        await announce(sessionId, `${prefix}rebuilt-1`, 'Rebuilt 1', running);
        await announce(sessionId, `${prefix}rebuilt-2`, 'Rebuilt 2', running);
        mark('child-workload:recreated');
      }
      mark('child-workload:done');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:permission:one')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      mark('child-permission:Researcher');
      const request = requestPermission(RESEARCHER_SESSION, 'smoke-child-permission-1', 'Child permission 1');
      await waitForRelease();
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'idle', stopReason: 'cancelled' });
      mark('child-permission:settled');
      mark(`child-permission-answer:${(await request).outcome.outcome}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:permission:root')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      mark('child-permission:Researcher');
      const childRequest = requestPermission(RESEARCHER_SESSION, 'smoke-child-permission', 'Child permission');
      // Pace unique child requests apart so each is tracked as its own card.
      await pause();
      mark('root-permission');
      const rootRequest = requestPermission(sessionId, 'smoke-root-permission', 'Root permission');
      // The release token settles the CHILD request only: a confirmed-cancelled
      // idle announcement runs the shared settle-once routine. The root request
      // stays outstanding on purpose (a root owner that never adds to the
      // descendant rollup).
      await waitForRelease();
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'idle', stopReason: 'cancelled' });
      mark('child-permission:settled');
      mark(`child-permission-answer:${(await childRequest).outcome.outcome}`);
      void rootRequest;
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:permission')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      await announce(sessionId, SILENT_SESSION, 'Silent', running);
      mark('child-announced:Researcher');
      mark('child-announced:Silent');
      mark('child-permission:Researcher');
      const first = requestPermission(RESEARCHER_SESSION, 'smoke-child-permission-1', 'Child permission 1');
      // Pace unique child requests apart so each is tracked as its own card;
      // the rollup then passes through `1 subagent needs input`.
      await pause();
      mark('child-permission:Silent');
      const second = requestPermission(SILENT_SESSION, 'smoke-child-permission-2', 'Child permission 2');
      await waitForRelease();
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'idle', stopReason: 'cancelled' });
      await announce(sessionId, SILENT_SESSION, 'Silent', { state: 'idle', stopReason: 'cancelled' });
      mark('child-permission:settled');
      mark(`child-permission-answer:${(await first).outcome.outcome}/${(await second).outcome.outcome}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    // 56-13 (SUB-15): two children, each with streamed content and one parked
    // form, so two tabs can hold independent child scope, values and reading
    // positions. A late chunk per child proves live updates while displayed.
    if (text.includes('child:forms')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      await announce(sessionId, SILENT_SESSION, 'Silent', running);
      mark('child-announced:Researcher');
      mark('child-announced:Silent');
      for (let i = 1; i <= 12; i += 1) {
        await chunk(RESEARCHER_SESSION, `researcher chunk ${i}`, `researcher-message-${i}`);
        await chunk(SILENT_SESSION, `silent chunk ${i}`, `silent-message-${i}`);
      }
      mark('child-forms:pending');
      const late = setTimeout(() => {
        void chunk(RESEARCHER_SESSION, 'researcher late chunk', 'researcher-late');
        void chunk(SILENT_SESSION, 'silent late chunk', 'silent-late');
        mark('child-forms:late');
      }, 1_500);
      const researcher = requestElicitation(RESEARCHER_SESSION, {
        mode: 'form',
        message: 'Child form',
        requestedSchema: CHILD_FORM_SCHEMA,
      });
      const silent = requestElicitation(SILENT_SESSION, {
        mode: 'form',
        message: 'Child form',
        requestedSchema: CHILD_FORM_SCHEMA,
      });
      void researcher.then(outcome => mark(`child-forms-answer:Researcher:${JSON.stringify(outcome)}`));
      void silent.then(outcome => mark(`child-forms-answer:Silent:${JSON.stringify(outcome)}`));
      const [researcherOutcome, silentOutcome] = await Promise.all([researcher, silent]);
      clearTimeout(late);
      mark(`child-forms-settled:${JSON.stringify([researcherOutcome, silentOutcome])}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:form')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      mark('child-form:pending');
      const outcome = await requestElicitation(RESEARCHER_SESSION, {
        mode: 'form',
        message: 'Child form',
        requestedSchema: CHILD_FORM_SCHEMA,
      });
      mark(`child-form-answer:${JSON.stringify(outcome)}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:url')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      mark('child-url:pending');
      const outcome = await requestElicitation(RESEARCHER_SESSION, {
        mode: 'url',
        message: 'Child link',
        url: 'https://example.com/child-form',
        elicitationId: 'child-e-url',
      });
      mark(`child-url-answer:${JSON.stringify(outcome)}`);
      // The agent reports the flow's completion as a notification, never an answer.
      await connection.client.notify(methods.client.elicitation.complete, { elicitationId: 'child-e-url' });
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:unknown')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      const outcome = await requestElicitation(RESEARCHER_SESSION, { mode: '_extension', message: '?' });
      mark(`child-unknown-answer:${JSON.stringify(outcome)}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:ids')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      await announce(sessionId, SILENT_SESSION, 'Silent', running);
      mark('child-announced:Researcher');
      mark('child-announced:Silent');
      mark('child-ids:numeric');
      const numeric = rawRequest(1, {
        sessionId: RESEARCHER_SESSION,
        toolCall: { toolCallId: 'smoke-child-numeric', title: 'Numeric id permission' },
        options: [...PERMISSION_OPTIONS],
      });
      await pause();
      mark('child-ids:string');
      const stringy = rawRequest('1', {
        sessionId: SILENT_SESSION,
        toolCall: { toolCallId: 'smoke-child-string', title: 'String id permission' },
        options: [...PERMISSION_OPTIONS],
      });
      const [first, second] = await Promise.all([numeric, stringy]);
      mark(`child-ids-answers:${JSON.stringify(first)}/${JSON.stringify(second)}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:stream:')) {
      const requested = Number(text.split('child:stream:')[1]!.trim().split(/\s+/)[0]);
      const count = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 1;
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      for (let i = 1; i <= count; i += 1) await chunk(RESEARCHER_SESSION, `child chunk ${i}`, `child-message-${i}`);
      // The root turn finishes while the child is displayed: the root's own
      // text must survive the child view without touching it.
      await text_(sessionId, 'Root finished.');
      mark(`child-stream:${count}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:usage')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      await announce(sessionId, SILENT_SESSION, 'Silent', running);
      await announce(sessionId, GHOST_SESSION, 'Ghost', running);
      mark('child-announced:Researcher');
      mark('child-announced:Silent');
      mark('child-announced:Ghost');
      // The root keeps its own cost; the children are never summed into it.
      await usage(sessionId, 1_200, 200_000, { amount: 1.2, currency: 'USD' });
      await usage(RESEARCHER_SESSION, 42, 200, { amount: 0.3, currency: 'USD' });
      await usage(SILENT_SESSION, 5, 200);
      mark('child-usage');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:retitle')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await announce(sessionId, RESEARCHER_SESSION, 'Analyst', running);
      mark('child-retitled:Analyst');
      await new Promise(resolve => setTimeout(resolve, 600));
      await announce(sessionId, RESEARCHER_SESSION, null, running);
      mark('child-retitled:fallback');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:dirs')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await notify({
        sessionUpdate: 'subagent_update',
        sessionId: RESEARCHER_SESSION,
        cwd: '/tmp/child-cwd',
        additionalDirectories: ['/tmp/child-extra'],
      }, sessionId);
      mark('child-dirs:set');
      // The host coalesces child changes on a 10ms timer; a real agent's patches
      // are not sub-millisecond apart, so pace them past the debounce window.
      await pause();
      await notify({ sessionUpdate: 'subagent_update', sessionId: RESEARCHER_SESSION, cwd: null, additionalDirectories: null }, sessionId);
      mark('child-dirs:cleared');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:image')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await image(RESEARCHER_SESSION, PNG_1X1);
      await image(RESEARCHER_SESSION, NOT_AN_IMAGE);
      mark('child-image');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:idle:')) {
      const title = text.split('child:idle:')[1]!.trim().split(/\s+/)[0] ?? 'Researcher';
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      await announce(sessionId, READER_SESSION, 'Reader', running);
      mark('child-announced:Researcher');
      mark('child-announced:Reader');
      const target = title === 'Reader' ? READER_SESSION : RESEARCHER_SESSION;
      const targetTitle = title === 'Reader' ? 'Reader' : 'Researcher';
      await announce(sessionId, target, targetTitle, { state: 'idle', stopReason: 'end_turn' });
      mark(`child-idle:${targetTitle}`);
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    if (text.includes('child:idle')) {
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', running);
      mark('child-announced:Researcher');
      await announce(sessionId, RESEARCHER_SESSION, 'Researcher', { state: 'idle', stopReason: 'end_turn' });
      mark('child-idle:Researcher');
      mark('prompt-done');
      return { stopReason: 'end_turn' };
    }
    await text_(sessionId, 'Smoke stream 1. ');
    mark('prompt-done');
    return { stopReason: 'end_turn' };
  });

// 56-07: one marker per cancel, naming the session it targeted, so a test can
// prove both the single send and that a descendant never received one.
app.onNotification(methods.agent.session.cancel, ({ params }) => {
  mark(`session-cancel:${params.sessionId}`);
  cancelled.get(params.sessionId)?.();
});
app.connect(ndJsonStream(Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>));
process.stdin.resume();
mark('agent-started');
mark(`pid:${process.pid}`);
