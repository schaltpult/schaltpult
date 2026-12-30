// Deterministic ACP agent behind the website screenshots (webapp and VS Code).
// Turn 1 plays a full coding turn (thought, plan, tools, diff, answer); any
// later prompt asks for a permission and waits, so the card can be captured.
import { Readable, Writable } from 'node:stream';
import { join } from 'node:path';
import { agent, methods, ndJsonStream, type AgentConnection } from '@agentclientprotocol/sdk/unstable';
import { SHARED_TERMS } from '../../src/presentation/commandCopy.ts';

let connection: AgentConnection;
let projectDir = process.cwd();
let turn = 0;

/** 0 (default) emits every update immediately, keeping screenshots identical.
 * >0 spaces updates and streams the answer for a watchable video recording. */
const PACE = Number(process.env.DEMO_PACE_MS ?? '0') || 0;
const pause = (ms: number): Promise<void> => (PACE > 0 && ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve());
/** Tutorial-only capability flags so gallery/video agents stay identical. */
const PROMPT_CAPS = process.env.DEMO_CAPABILITIES === '1';
const HISTORY = process.env.DEMO_HISTORY === '1';

const SESSION_ID = 'demo-session';
/** Turns held open until session/cancel (tutorial Stop and queue capture). */
const held = new Map<string, () => void>();

/** The screenshots shift the clock; keep the reported reset times inside the frame. */
const SHOTS_START = Date.parse(process.env.SCHALTPULT_SHOTS_CLOCK ?? '');
const clockNow = (): number => Number.isFinite(SHOTS_START) ? SHOTS_START : Date.now();
const quotaStatus = () => ({
  pools: [{
    poolId: 'plan',
    label: SHARED_TERMS.sidebar.planUsage,
    state: 'available',
    meters: [
      { meterId: 'five-hour', label: '5-hour', usedPercent: 42, resetsAt: new Date(clockNow() + 3 * 3_600_000).toISOString() },
    ],
  }],
});

const ANSWER = [
  'I hardened the retry loop in `src/http/client.ts`:',
  '',
  '- **Exponential backoff** starting at 250 ms, capped at 30 seconds',
  '- **Full jitter** so parallel clients do not stampede',
  '- **Five attempts** per request before the failure surfaces',
  '- **Retry-After** honoured when the server sends it',
  '- **Abort signal** passed through, so a cancelled request stops retrying',
  '',
  '```ts',
  'const delay = Math.min(30_000, 2 ** attempt * 250);',
  'await sleep(delay * jitter(attempt));',
  '```',
  '',
  'One test still fails: `retries > caps delay at 30s` expects a fixed delay. Want me to update the test?',
].join('\n');

const OLD_TEXT = 'const delay = 1000;\nawait sleep(delay);\nconst response = await fetch(url);\n';
const NEW_TEXT = 'const delay = Math.min(30_000, 2 ** attempt * 250);\nawait sleep(delay * jitter(attempt));\nconst response = await fetch(url, { signal });\n';

type StepStatus = 'pending' | 'in_progress' | 'completed';
const PLAN_STEPS = [
  { content: 'Read src/http/client.ts', priority: 'high' },
  { content: 'Add exponential backoff with jitter', priority: 'high' },
  { content: 'Run unit tests', priority: 'medium' },
  { content: 'Update the delay test', priority: 'low' },
] as const;
const planUpdate = (statuses: readonly [StepStatus, StepStatus, StepStatus, StepStatus]) => ({
  sessionUpdate: 'plan',
  entries: PLAN_STEPS.map((step, index) => ({ ...step, status: statuses[index] })),
});
const readUpdate = () => ({
  sessionUpdate: 'tool_call',
  toolCallId: 'demo-read',
  title: 'Read src/http/client.ts',
  kind: 'read',
  status: 'completed',
  content: [{ type: 'content', content: { type: 'text', text: 'export async function fetchJson(url: string) { return fetch(url).then(r => r.json()); }' } }],
});
const editUpdate = () => ({
  sessionUpdate: 'tool_call',
  toolCallId: 'demo-edit',
  title: 'Edit src/http/client.ts',
  kind: 'edit',
  status: 'completed',
  content: [{ type: 'diff', path: join(projectDir, 'src/http/client.ts'), oldText: OLD_TEXT, newText: NEW_TEXT }],
});
const execUpdate = () => ({
  sessionUpdate: 'tool_call',
  toolCallId: 'demo-exec',
  title: 'npm test',
  kind: 'execute',
  status: 'failed',
  content: [{ type: 'content', content: { type: 'text', text: '41 passing, 1 failing: retries > caps delay at 30s' } }],
});
const usageUpdate = () => ({ sessionUpdate: 'usage_update', used: 48_200, size: 200_000, cost: { amount: 0.42, currency: 'USD' } });

/** History stays inside the screenshot frame: timestamps are relative to the epoch. */
const HISTORY_EPOCH = Number.isFinite(SHOTS_START) ? SHOTS_START : Date.UTC(2026, 11, 1, 12, 0, 0);
const minutesBeforeEpoch = (minutes: number): string => new Date(HISTORY_EPOCH - minutes * 60_000).toISOString();
const HISTORY_SESSIONS = [
  { sessionId: 'demo-history-1', title: 'Harden the retry loop in the http client', updatedAt: minutesBeforeEpoch(20) },
  { sessionId: 'demo-history-2', title: 'Update the retry delay test', updatedAt: minutesBeforeEpoch(105) },
];

async function replayHistory(sessionId: string): Promise<void> {
  const update = (value: unknown) =>
    connection.client.notify(methods.client.session.update, { sessionId, update: value as never });
  await update({ sessionUpdate: 'user_message_chunk', messageId: 'history-user', content: { type: 'text', text: 'Harden the retry logic in the http client' } });
  await update({ sessionUpdate: 'agent_thought_chunk', messageId: 'history-thought', content: { type: 'text', text: 'The retry loop needs a bounded delay. Read the client, patch the backoff, then run the tests.' } });
  await update(planUpdate(['completed', 'completed', 'in_progress', 'pending']));
  await update(readUpdate());
  await update(editUpdate());
  await update(execUpdate());
  await update(usageUpdate());
  await update({ sessionUpdate: 'agent_message_chunk', messageId: 'history-answer', content: { type: 'text', text: ANSWER } });
}

const app = agent({ name: 'demo' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: 1,
    agentCapabilities: {
      quota: {},
      ...(PROMPT_CAPS ? { promptCapabilities: { image: true, audio: true, embeddedContext: true } } : {}),
      ...(HISTORY ? { loadSession: true, sessionCapabilities: { list: {} } } : {}),
    },
    agentInfo: { name: 'demo', version: '1' },
  }))
  .onRequest(methods.agent.session.new, ({ params }) => {
    const cwd = (params as { cwd?: unknown }).cwd;
    if (typeof cwd === 'string' && cwd.length > 0) projectDir = cwd;
    return { sessionId: SESSION_ID };
  })
  .onRequest(methods.agent.quota.status, () => quotaStatus())
  .onRequest(methods.agent.session.list, ({ params }) => {
    const cwd = (params as { cwd?: unknown }).cwd;
    const dir = typeof cwd === 'string' && cwd.length > 0 ? cwd : projectDir;
    return { sessions: HISTORY_SESSIONS.map(session => ({ ...session, cwd: dir })) };
  })
  .onRequest(methods.agent.session.load, async ({ params }) => {
    const sessionId = (params as { sessionId?: unknown }).sessionId;
    if (typeof sessionId === 'string') await replayHistory(sessionId);
    return {};
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => {
    const sessionId = (params as { sessionId?: unknown }).sessionId;
    if (typeof sessionId === 'string') held.get(sessionId)?.();
  })
  .onRequest(methods.agent.session.prompt, async ({ params }) => {
    const { sessionId, prompt } = params as { sessionId: string; prompt?: Array<{ type?: string; text?: string }> };
    const promptText = Array.isArray(prompt)
      ? prompt.filter(block => block.type === 'text').map(block => block.text ?? '').join(' ')
      : '';
    const update = (value: unknown) =>
      connection.client.notify(methods.client.session.update, { sessionId, update: value as never });
    const sendText = async (text: string): Promise<void> => {
      if (PACE <= 0) {
        await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
        return;
      }
      const words = text.match(/\S+\s*/g) ?? [text];
      for (let index = 0; index < words.length; index += 3) {
        await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: words.slice(index, index + 3).join('') } });
        await pause(Math.max(18, PACE / 12));
      }
    };
    if (promptText.includes('release build')) {
      let release!: () => void;
      const stopped = new Promise<void>(resolve => { release = resolve; });
      held.set(sessionId, release);
      await update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Run the release build; the reviewer checks the changelog meanwhile.' } });
      await update({
        sessionUpdate: 'subagent_update',
        sessionId: 'demo-reviewer',
        title: 'Reviewer',
        description: 'Checks the changelog while the build runs',
        capabilities: { cancel: {} },
        state: { state: 'running' },
      });
      await update({
        sessionUpdate: 'tool_call',
        toolCallId: 'demo-release',
        title: 'Run the release build',
        kind: 'execute',
        status: 'in_progress',
        content: [{ type: 'content', content: { type: 'text', text: 'Building the release bundle…' } }],
      });
      await stopped;
      held.delete(sessionId);
      await update({ sessionUpdate: 'subagent_update', sessionId: 'demo-reviewer', state: { state: 'idle', stopReason: 'cancelled' } });
      await update({ sessionUpdate: 'tool_call_update', toolCallId: 'demo-release', status: 'cancelled' });
      await sendText('Stopped the release build.');
      return { stopReason: 'cancelled' };
    }
    if (promptText.includes('full test suite')) {
      let release!: () => void;
      const stopped = new Promise<void>(resolve => { release = resolve; });
      held.set(sessionId, release);
      await update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Run the full test suite, then check the retry changes.' } });
      await update({
        sessionUpdate: 'tool_call',
        toolCallId: 'demo-suite',
        title: 'Run the full test suite',
        kind: 'execute',
        status: 'in_progress',
        content: [{ type: 'content', content: { type: 'text', text: '41 passing, 1 failing so far…' } }],
      });
      await stopped;
      held.delete(sessionId);
      await update({ sessionUpdate: 'tool_call_update', toolCallId: 'demo-suite', status: 'cancelled' });
      await sendText('Stopped the test run.');
      return { stopReason: 'cancelled' };
    }
    turn += 1;
    // The chat of the second project goes straight to the question.
    if (turn === 1 && promptText.startsWith('Update the')) turn = 2;
    if (turn > 2) {
      await pause(PACE * 0.5);
      await update({
        sessionUpdate: 'tool_call',
        toolCallId: 'demo-exec-rerun',
        title: 'npm test',
        kind: 'execute',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: '42 passing, 0 failing' } }],
      });
      await pause(PACE);
      await sendText('All 42 tests pass. The retry loop now backs off exponentially with full jitter and caps at 30 seconds.');
      return { stopReason: 'end_turn' };
    }
    if (turn > 1) {
      await pause(PACE);
      await update({
        sessionUpdate: 'tool_call',
        toolCallId: 'demo-update-test',
        title: 'Edit test/http/retry.test.ts',
        kind: 'edit',
        status: 'pending',
      });
      await pause(PACE * 0.8);
      const answer = await connection.client.request(methods.client.session.requestPermission, {
        sessionId,
        toolCall: { toolCallId: 'demo-update-test', title: 'Edit test/http/retry.test.ts' },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'always', name: 'Always allow edits', kind: 'allow_always' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      });
      await pause(PACE * 0.5);
      const rejected = answer.outcome.outcome !== 'selected'
        || ('optionId' in answer.outcome && answer.outcome.optionId === 'reject');
      if (PACE > 0) await update({ sessionUpdate: 'tool_call_update', toolCallId: 'demo-update-test', status: rejected ? 'failed' : 'completed' });
      await sendText(rejected ? 'Okay, I left the test as it is.' : 'Updating the test now.');
      return { stopReason: 'end_turn' };
    }
    await pause(PACE * 0.5);
    await update({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'The retry loop needs a bounded delay. Read the client, patch the backoff, then run the tests.' },
    });
    await pause(PACE);
    if (PACE <= 0) {
      await update(planUpdate(['completed', 'completed', 'in_progress', 'pending']));
      await update(readUpdate());
      await update(editUpdate());
      await update(execUpdate());
      await update(usageUpdate());
      await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ANSWER } });
      return { stopReason: 'end_turn' };
    }
    // Paced video turn: the plan advances as each step lands, then the answer streams.
    await update(planUpdate(['in_progress', 'pending', 'pending', 'pending']));
    await pause(PACE);
    await update(readUpdate());
    await pause(PACE * 0.7);
    await update(planUpdate(['completed', 'in_progress', 'pending', 'pending']));
    await pause(PACE * 0.5);
    await update(editUpdate());
    await pause(PACE * 0.8);
    await update(planUpdate(['completed', 'completed', 'in_progress', 'pending']));
    await pause(PACE * 0.5);
    await update(execUpdate());
    await update(usageUpdate());
    await pause(PACE);
    await sendText(ANSWER);
    return { stopReason: 'end_turn' };
  });
app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
