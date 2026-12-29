// R2-5: a deterministic agent for the round-2 transcript-row spec. It writes
// start-up stderr during initialize and session/new (before the first prompt),
// then one thought and one edit tool call with a captured diff.
import { Readable, Writable } from 'node:stream';
import { join } from 'node:path';
import { agent, methods, ndJsonStream, type AgentConnection } from '@agentclientprotocol/sdk/unstable';
import { installTransportLifetime } from "../../../support/fixtureLifetime.ts";

installTransportLifetime();

let connection: AgentConnection;
let projectDir = process.cwd();

const SESSION_ID = 'round2-rows-session';
const OLD_TEXT = 'const delay = 1000;\nawait sleep(delay);\n';
const NEW_TEXT = 'const delay = Math.min(30_000, 2 ** attempt * 250);\nawait sleep(delay * jitter(attempt));\n';

const app = agent({ name: 'round2-rows' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, () => {
    process.stderr.write('rows: initialize\n');
    return {
      protocolVersion: 1,
      agentCapabilities: {},
      agentInfo: { name: 'round2-rows', version: '1' },
    };
  })
  .onRequest(methods.agent.session.new, ({ params }) => {
    process.stderr.write('rows: session/new\n');
    const cwd = (params as { cwd?: unknown }).cwd;
    if (typeof cwd === 'string' && cwd.length > 0) projectDir = cwd;
    return { sessionId: SESSION_ID };
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId } }) => {
    process.stderr.write('rows: prompt\n');
    const update = (value: unknown) =>
      connection.client.notify(methods.client.session.update, { sessionId, update: value as never });
    await update({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'Bound the retry delay, then patch the client.' },
    });
    await update({
      sessionUpdate: 'tool_call',
      toolCallId: 'rows-read',
      title: 'Read src/http/client.ts',
      kind: 'read',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'export async function fetchJson(url: string) { return fetch(url).then(r => r.json()); }' } }],
    });
    await update({
      sessionUpdate: 'tool_call',
      toolCallId: 'rows-edit',
      title: 'Edit src/http/client.ts',
      kind: 'edit',
      status: 'completed',
      content: [{ type: 'diff', path: join(projectDir, 'src/http/client.ts'), oldText: OLD_TEXT, newText: NEW_TEXT }],
    });
    await update({
      sessionUpdate: 'tool_call',
      toolCallId: 'rows-fail',
      title: 'Run tests',
      kind: 'execute',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: '1 failing' } }],
    });
    await update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Retry delay is now bounded; review the client patch.' },
    });
    return { stopReason: 'end_turn' };
  });

app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
