// 40-15 diagnostics evidence agent: real stdio ACP process that emits
// deterministic stderr (fragmented UTF-8, control characters, hostile HTML,
// credential sentinels) before and during a chat, and can crash on demand.
// Markers are real-fs evidence the tests own.
import { Readable, Writable } from 'node:stream';
import { appendFileSync } from 'node:fs';
import { agent, methods, ndJsonStream, type AgentConnection } from '@agentclientprotocol/sdk/unstable';

const mark = (line: string): void => {
  const path = process.env.DIAG_MARKER;
  if (!path) return;
  try { appendFileSync(path, `${line}\n`); } catch { /* markers are best-effort */ }
};

mark(`pid:${process.pid}`);

const writeFragmented = (): void => {
  // "café 🎉" split across two byte writes: the last é byte and the emoji
  // begin in the second chunk, so a chunk-local decoder would corrupt them.
  const text = Buffer.from('café 🎉', 'utf8');
  process.stderr.write(text.subarray(0, 4));
  process.stderr.write(text.subarray(4));
  process.stderr.write('\n');
};
writeFragmented();

// Agent-controlled hostile markup: inert text in the drawer, never parsed.
process.stderr.write('<img src=x onerror="window.__pwned=1"><a href="https://evil.invalid">evil</a>\n');
const secret = process.env.DIAG_SECRET;
if (secret) process.stderr.write(`credential=${secret}\n`);
process.stderr.write('control\u0007byte\n');
// Width-regression probe: one unbroken token must wrap, never truncate.
process.stderr.write(`longtoken:${'x'.repeat(600)}\n`);

let connection: AgentConnection;
const app = agent({ name: 'diagnostics-smoke' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, () => {
    mark('initialize');
    return { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'diagnostics-smoke', version: '1' }, authMethods: [] };
  })
  .onRequest(methods.agent.session.new, () => {
    mark('session-new');
    return { sessionId: 'diagnostics-session' };
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId, prompt } }) => {
    mark('prompt-start');
    const text = prompt.filter(block => block.type === 'text').map(block => block.type === 'text' ? block.text : '').join(' ');
    if (text.includes('hold')) {
      mark('holding');
      // Never settle: the server, not the page, owns this work.
      await new Promise<void>(() => {});
    }
    if (process.env.DIAG_CRASH === '1') {
      process.stderr.write('diag: fatal before reply\n');
      process.exit(3);
    }
    await connection.client.notify(methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'diag reply' } },
    });
    mark('prompt-done');
    return { stopReason: 'end_turn' };
  });
app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
mark('agent-started');
