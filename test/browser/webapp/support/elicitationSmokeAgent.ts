// 43-06 browser-evidence fixture: a REAL ACP agent process that asks root
// form/URL elicitations over the real stdio transport and records the answer
// markers the Chromium spec asserts on. Markers are best-effort file appends.
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, type AgentConnection } from '@agentclientprotocol/sdk/unstable';
import { installTransportLifetime } from "../../../support/fixtureLifetime.ts";
import { markerMark } from "../../../support/smokeAgentKit.ts";

const mark = markerMark("SMOKE_MARKER");
installTransportLifetime(mark);

let connection: AgentConnection;
const URL_TARGET = process.env.SMOKE_URL ?? 'https://example.com/elicitation-target';
const URL_ID = 'elicit-url-1';

const FORM_SCHEMA = {
  type: 'object',
  properties: {
    note: { type: 'string', title: 'Note', default: 'hello' },
    count: { type: 'integer', title: 'Count', minimum: 1, maximum: 9, default: 3 },
    urgent: { type: 'boolean', title: 'Urgent', default: true },
    priority: { type: 'string', title: 'Priority', enum: ['low', 'high'], default: 'low' },
  },
  required: ['note'],
};

const GAP_SCHEMA = {
  type: 'object',
  properties: {
    known: { type: 'string', title: 'Known' },
    weird: { type: 'mystery' },
  },
  required: ['weird'],
};

const UNCONSTRUCTABLE_SCHEMA = {
  type: 'object',
  properties: { weird: { type: 'mystery' } },
};

const app = agent({ name: 'elicitation-smoke' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, () => {
    mark('initialize');
    return { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'elicitation-smoke', version: '1' }, authMethods: [] };
  })
  .onRequest(methods.agent.session.new, () => {
    mark('session-new');
    return { sessionId: 'elicit-session' };
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId, prompt } }) => {
    const text = prompt.filter(block => block.type === 'text').map(block => block.type === 'text' ? block.text : '').join(' ');
    const update = (value: string) => connection.client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } } });
    mark(`prompt-start:${text.slice(0, 40)}`);

    const ask = async (params: Record<string, unknown>): Promise<Record<string, unknown>> => {
      mark('elicitation-request');
      const answer = await connection.client.request(methods.client.elicitation.create, params as never);
      mark(`elicitation-answer:${JSON.stringify(answer)}`);
      return answer as unknown as Record<string, unknown>;
    };

    if (text.includes('elicit form')) {
      await ask({ sessionId, mode: 'form', message: 'Tell me how to proceed', requestedSchema: FORM_SCHEMA });
      await update('Form: answered');
    } else if (text.includes('elicit gap')) {
      await ask({ sessionId, mode: 'form', message: 'Pick a known and an unknown', requestedSchema: GAP_SCHEMA });
      await update('Gap: settled');
    } else if (text.includes('elicit unconstructable')) {
      await ask({ sessionId, mode: 'form', message: 'Unrenderable question', requestedSchema: UNCONSTRUCTABLE_SCHEMA });
      await update('Unconstructable: settled');
    } else if (text.includes('elicit url')) {
      await ask({ sessionId, mode: 'url', message: 'Open the target site', url: URL_TARGET, elicitationId: URL_ID });
      await update('Url: accepted');
    } else if (text.includes('elicit complete')) {
      connection.client.notify(methods.client.elicitation.complete, { elicitationId: URL_ID });
      mark('elicitation-complete');
      await update('Url: finished');
    } else {
      await update('Smoke stream.');
    }
    return { stopReason: 'end_turn' };
  });

app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
mark('agent-started');
