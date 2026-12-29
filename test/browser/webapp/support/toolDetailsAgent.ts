// 54-05: a real ACP agent whose one turn emits tool calls with retained raw
// JSON and captured diff blocks, including hostile payloads, a capped body,
// a new-file diff and a truncated side. The agent never reads the file: every
// body is fixed at sessionUpdate time, so a later disk edit cannot change it.
import { Readable, Writable } from 'node:stream';
import { join } from 'node:path';
import { agent, methods, ndJsonStream, type AgentConnection } from '@agentclientprotocol/sdk/unstable';
import { installTransportLifetime } from "../../../support/fixtureLifetime.ts";

installTransportLifetime();

let connection: AgentConnection;
let projectDir = process.cwd();

const HOSTILE = '<script>alert(1)</script><svg onload="alert(2)"></svg>';

const app = agent({ name: 'tool-details-smoke' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: 1,
    agentCapabilities: {},
    agentInfo: { name: 'tool-details-smoke', version: '1' },
  }))
  .onRequest(methods.agent.session.new, ({ params }) => {
    const cwd = (params as { cwd?: unknown }).cwd;
    if (typeof cwd === 'string' && cwd.length > 0) projectDir = cwd;
    return { sessionId: 'tool-details-session' };
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId } }) => {
    const path = join(projectDir, 'captured.txt');
    // 1. Failed row with hostile raw output and a hostile complete diff.
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'td-failed',
        title: 'Inspect hostile payload',
        kind: 'read',
        status: 'completed',
        content: [{ type: 'text', text: 'captured at call time' }],
        rawInput: { command: HOSTILE },
        rawOutput: { output: HOSTILE },
      },
    });
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'td-failed',
        status: 'failed',
        content: [
          {
            type: 'diff',
            path,
            oldText: `OLD-CAPTURED ${HOSTILE}`,
            newText: `NEW-CAPTURED ${HOSTILE}`,
          },
        ],
      },
    });
    // 2. Capped raw output: > RAW_DETAIL_CAP, marker is host-appended.
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'td-truncated',
        title: 'Capped output',
        kind: 'execute',
        status: 'completed',
        content: [{ type: 'text', text: 'done' }],
        rawInput: { small: 'input' },
        rawOutput: 'z'.repeat(100_001),
      },
    });
    // 3. New-file diff (oldText null) plus one truncated side refusal.
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'td-newfile',
        title: 'New file diff',
        kind: 'edit',
        status: 'completed',
        content: [
          { type: 'diff', path: join(projectDir, 'brand-new.txt'), oldText: null, newText: 'CREATED-AT-CAPTURE' },
          { type: 'diff', path: join(projectDir, 'refused.txt'), oldText: 'a'.repeat(100_001), newText: 'new' },
        ],
      },
    });
    // 4. Delimiter-bearing captured sides: the separator lives inside BOTH
    // sides, so each marker can only stay on its own side when the wire keeps
    // the sides as separate fields.
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'td-delimiter',
        title: 'Delimiter diff',
        kind: 'edit',
        status: 'completed',
        content: [{ type: 'text', text: 'captured at call time' }],
      },
    });
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'td-delimiter',
        content: [
          {
            type: 'diff',
            path: join(projectDir, 'delimited.txt'),
            oldText: 'OLD-A\n---\nOLD-B',
            newText: 'NEW-A\n---\nNEW-B',
          },
        ],
      },
    });
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'done' },
      },
    });
    return { stopReason: 'end_turn' };
  });

app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
