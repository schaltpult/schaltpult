import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, type AgentConnection } from '@agentclientprotocol/sdk/unstable';

// 47-09: navigation evidence fixture. A copy of the installed smoke agent that
// additionally marks session/load and session/resume, and keeps a "hold" turn
// streaming on an interval until cancel — the interleaved-stream oracle.


// 40-10 tracer evidence: real fs markers for initialize/session-new, opt-in
// via SMOKE_MARKER (a temp path the test owns). Env joins the consent identity.
import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const fixtureRequire = createRequire(pathToFileURL(process.argv[1] ?? ''));
const { finishSmokePrompt, markSmokeStart, runSmokePromptBranches, settleCancelledPrompt } = fixtureRequire(process.argv[1]?.endsWith('.ts') ? './smokePromptHandlers.ts' : './smokePromptHandlers.js') as typeof import('./smokePromptHandlers.js');
const mark = (line: string) => { if (process.env.SMOKE_MARKER) { try { appendFileSync(process.env.SMOKE_MARKER, `${line}\n`); } catch { /* markers are best-effort evidence */ } } };

let connection: AgentConnection;
const held = new Map<string, () => void>();
// 40-11: deterministic session/new latency — the acceptance/session-creation
// tracer needs real in-flight windows (newer typing, close-before-response).
const delayNewMs = Number(process.env.SMOKE_DELAY_NEW_MS ?? '0');
// 47-03: a deterministic in-flight launch window — the guard is held until
// initialize answers, so a duplicate same-agent launch can be refused in tests.
const delayInitializeMs = Number(process.env.SMOKE_DELAY_INITIALIZE_MS ?? '0');
const app = agent({ name: 'installed-smoke' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, async () => {
    if (delayInitializeMs > 0) await new Promise<void>(resolve => setTimeout(resolve, delayInitializeMs));
    process.stderr.write('smoke: initialize\n'); mark('initialize');
    return { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'installed-smoke', version: '1' }, authMethods: [] };
  })
  .onRequest(methods.agent.session.new, async () => {
    if (delayNewMs > 0) await new Promise<void>(resolve => setTimeout(resolve, delayNewMs));
    process.stderr.write('smoke: session/new\n'); mark('session-new');
    // NAV-01: both roots deliberately answer with the same raw sessionId.
    mark('session-new-id:smoke-session');
    return { sessionId: 'smoke-session' };
  })
  .onRequest(methods.agent.session.load, async () => {
    // NAV-04: navigation must never reach this handler.
    process.stderr.write('smoke: session/load\n'); mark('session-load');
    return {};
  })
  .onRequest(methods.agent.session.resume, async () => {
    // NAV-04: navigation must never reach this handler.
    process.stderr.write('smoke: session/resume\n'); mark('session-resume');
    return {};
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId, prompt } }) => {
    const text = prompt.filter(block => block.type === 'text').map(block => block.type === 'text' ? block.text : '').join(' ');
    const update = (text: string) => connection.client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
    const chunk = (update: Record<string, unknown>) => connection.client.notify(methods.client.session.update, { sessionId, update });
    mark(`prompt-start:${text.slice(0, 40)}`);
    process.stderr.write('installed smoke stderr\n');
    const promptDone = await runSmokePromptBranches({ text, chunk, update });
    if (promptDone !== undefined) return promptDone;
    if (text.includes('hold')) {
      // 47-09 NAV-01: keep emitting chunks until cancel so two live roots can
      // be observed streaming independently (release one, the other continues).
      let cancelled = false;
      held.set(sessionId, () => { cancelled = true; });
      await update('Hold stream 1.');
      let chunk = 0;
      while (!cancelled) {
        await new Promise<void>(resolve => setTimeout(resolve, 150));
        if (cancelled) break;
        chunk += 1;
        await update(` Hold chunk ${chunk}.`);
      }
      held.delete(sessionId);
      return settleCancelledPrompt({ update, afterCancel: "late-update" });
    }
    return finishSmokePrompt({ text, chunk, update, mark, connection, sessionId });
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => { mark('session-cancel'); held.get(params.sessionId)?.(); });
app.connect(ndJsonStream(Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>));
process.stdin.resume();
markSmokeStart(mark, ["argv"]);
mark('agent-started');
