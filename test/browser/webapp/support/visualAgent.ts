// Stage 8: the deterministic ACP agent behind the visual-regression baselines.
// One turn with fixed text, fixed order and no delays or randomness, so the
// only variables left in a capture are the ones the spec masks or freezes.
import { Readable, Writable } from 'node:stream';
import { join } from 'node:path';
import { agent, methods, ndJsonStream, type AgentConnection } from '@agentclientprotocol/sdk/unstable';
import { installTransportLifetime } from "../../../support/fixtureLifetime.ts";

installTransportLifetime();

let connection: AgentConnection;
let projectDir = process.cwd();

const SESSION_ID = 'visual-session';

const ANSWER = [
  'I hardened the retry loop in `src/http/client.ts`:',
  '',
  '- **Exponential backoff** starting at 250 ms, capped at 30 seconds',
  '- **Full jitter** so parallel clients do not stampede',
  '- **Five attempts** per request before the failure surfaces',
  '- **Retry-After** honoured when the server sends it',
  '- **Abort signal** passed through, so a cancelled request stops retrying',
  '- **Idempotent methods only** are retried automatically',
  '- **One log line** per retry, with the attempt number and delay',
  '- **No retry** on client errors other than 429',
  '- **Timeouts** count as a failed attempt',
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

const app = agent({ name: 'visual' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: 1,
    agentCapabilities: {},
    agentInfo: { name: 'visual', version: '1' },
  }))
  .onRequest(methods.agent.session.new, ({ params }) => {
    const cwd = (params as { cwd?: unknown }).cwd;
    if (typeof cwd === 'string' && cwd.length > 0) projectDir = cwd;
    return { sessionId: SESSION_ID };
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId } }) => {
    const update = (value: unknown) =>
      connection.client.notify(methods.client.session.update, { sessionId, update: value as never });
    await update({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'The retry loop needs a bounded delay. Read the client, patch the backoff, then run the tests.' },
    });
    await update({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read src/http/client.ts', priority: 'high', status: 'completed' },
        { content: 'Add exponential backoff with jitter', priority: 'high', status: 'in_progress' },
        { content: 'Run unit tests', priority: 'medium', status: 'pending' },
      ],
    });
    await update({
      sessionUpdate: 'tool_call',
      toolCallId: 'visual-read',
      title: 'Read src/http/client.ts',
      kind: 'read',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'export async function fetchJson(url: string) { return fetch(url).then(r => r.json()); }' } }],
    });
    await update({
      sessionUpdate: 'tool_call',
      toolCallId: 'visual-edit',
      title: 'Edit src/http/client.ts',
      kind: 'edit',
      status: 'completed',
      content: [{ type: 'diff', path: join(projectDir, 'src/http/client.ts'), oldText: OLD_TEXT, newText: NEW_TEXT }],
    });
    await update({
      sessionUpdate: 'tool_call',
      toolCallId: 'visual-exec',
      title: 'npm test',
      kind: 'execute',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: '1 failing: retries > caps delay at 30s' } }],
    });
    await update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ANSWER } });
    return { stopReason: 'end_turn' };
  });

app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
