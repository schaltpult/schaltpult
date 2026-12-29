// 46-06 (AUTH-01/AUTH-02/AUTH-03): a REAL ACP agent process for the browser
// sign-in evidence. Modes:
//   agent    — two agent-type methods; session/new is auth-gated until
//              authenticate, so the flow must wait for an explicit pick.
//   terminal — one terminal-type method with literal args/env; session/new is
//              auth-gated and can never clear (the browser must not
//              authenticate a terminal method).
//   none     — no auth methods, no gate; a plain streaming agent used for the
//              unrelated-chat continuity case.
// Every observable event is appended to SMOKE_MARKER, prefixed with SMOKE_TAG.
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, RequestError, type AgentConnection } from '@agentclientprotocol/sdk/unstable';
import { installTransportLifetime } from "../../../support/fixtureLifetime.ts";
import { markerMark } from "../../../support/smokeAgentKit.ts";

const tag = process.env.SMOKE_TAG ?? 'agent';
const mark = markerMark("SMOKE_MARKER", () => `${tag}:`);
installTransportLifetime(mark);

const mode = process.env.SMOKE_AUTH_MODE ?? 'agent';

const AGENT_METHODS = [
  { id: 'agent-one', name: 'Agent one', description: 'First agent method', type: 'agent' },
  { id: 'agent-two', name: 'Agent two', description: 'Second agent method', type: 'agent' },
];
const TERMINAL_METHODS = [
  {
    id: 'terminal-login',
    name: 'Terminal login',
    description: 'Run the login command',
    type: 'terminal',
    // Literal args + test-only overlays; SMOKE_OVERRIDE also exists in the
    // agent definition, so the card must show the method value with method precedence.
    args: ['login'],
    env: { SMOKE_METHOD: 'method-value', SMOKE_OVERRIDE: 'method-value' },
  },
];

const authMethods =
  mode === 'agent' ? AGENT_METHODS : mode === 'terminal' ? TERMINAL_METHODS : [];
let authenticated = false;

let connection: AgentConnection;
const app = agent({ name: 'auth-smoke' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, () => {
    mark('initialize');
    return {
      protocolVersion: 1,
      agentCapabilities: {},
      agentInfo: { name: 'auth-smoke', version: '1' },
      authMethods,
    };
  })
  .onRequest(methods.agent.authenticate, ({ params }) => {
    mark(`authenticate:${params.methodId}`);
    authenticated = true;
    return {};
  })
  .onRequest(methods.agent.session.new, () => {
    if (mode !== 'none' && !authenticated) {
      mark('session-new-gated');
      throw new RequestError(-32000, 'Authentication required');
    }
    mark('session-new-ok');
    return { sessionId: 'auth-session' };
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId, prompt } }) => {
    const text = prompt
      .filter(block => block.type === 'text')
      .map(block => block.type === 'text' ? block.text : '')
      .join(' ');
    mark(`prompt-start:${text}`);
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Echo: ${text}` } },
    });
    return { stopReason: 'end_turn' };
  });

app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
mark('agent-started');
