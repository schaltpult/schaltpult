// 53-05: a real ACP agent whose one turn reports a stored tool location inside
// the project (the browser Files spec's stored-location fixture). It never
// reads the file itself — the host re-resolves the path from the tool item at
// receipt-time cwd, and the client issues the contained files/read.
import { Readable, Writable } from 'node:stream';
import { dirname, join } from 'node:path';
import { agent, methods, ndJsonStream, type AgentConnection } from '@agentclientprotocol/sdk/unstable';
import { installTransportLifetime } from "../../../support/fixtureLifetime.ts";

installTransportLifetime();

let connection: AgentConnection;
let projectDir = process.cwd();

const app = agent({ name: 'files-smoke' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: 1,
    agentCapabilities: {},
    agentInfo: { name: 'files-smoke', version: '1' },
  }))
  .onRequest(methods.agent.session.new, ({ params }) => {
    const cwd = (params as { cwd?: unknown }).cwd;
    if (typeof cwd === 'string' && cwd.length > 0) projectDir = cwd;
    return { sessionId: 'files-session' };
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId } }) => {
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'files-tool',
        title: 'Read hello.txt',
        kind: 'read',
        status: 'completed',
        content: [{ type: 'text', text: 'tool body' }],
        locations: [
          { path: join(projectDir, 'hello.txt'), line: 2 },
          { path: join(projectDir, 'deep.txt'), line: 320 },
          { path: join(dirname(projectDir), 'outside.txt'), line: 1 },
        ],
      },
    });
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } },
    });
    return { stopReason: 'end_turn' };
  });

app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
