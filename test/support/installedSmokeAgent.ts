import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, RequestError, type AgentConnection, type SessionConfigOption } from '@agentclientprotocol/sdk/unstable';


// 40-10 tracer evidence: real fs markers for initialize/session-new, opt-in
// via SMOKE_MARKER (a temp path the test owns). Env joins the consent identity.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installTransportLifetime } from './fixtureLifetime.ts';
import { envMarkerWriter } from './markerFile.ts';
const fixtureRequire = createRequire(pathToFileURL(process.argv[1] ?? ''));
const { finishSmokePrompt, markSmokeStart, runSmokePromptBranches, settleCancelledPrompt } = fixtureRequire(process.argv[1]?.endsWith('.ts') ? './smokePromptHandlers.ts' : './smokePromptHandlers.js') as typeof import('./smokePromptHandlers.js');
const mark = envMarkerWriter('SMOKE_MARKER');
// A process that dies at start, from the moment the test creates this file.
if (process.env.SMOKE_EXIT_AT_START_FILE && existsSync(process.env.SMOKE_EXIT_AT_START_FILE)) process.exit(3);

// 49.1-07 (REVIEW WR-03): a closed or errored transport is the only signal that
// the server which owned this agent is gone; the shared guard ends the process.
installTransportLifetime(mark);

let connection: AgentConnection;
const held = new Map<string, () => void>();
// 40-11: deterministic session/new latency — the acceptance/session-creation
// tracer needs real in-flight windows (newer typing, close-before-response).
const delayNewMs = Number(process.env.SMOKE_DELAY_NEW_MS ?? '0');
// 47-03: a deterministic in-flight launch window — the guard is held until
// initialize answers, so a duplicate same-agent launch can be refused in tests.
const delayInitializeMs = Number(process.env.SMOKE_DELAY_INITIALIZE_MS ?? '0');
// 49-11 test-only delivery outcomes: a definite agent refusal (JSON-RPC error
// answer) and a transport close right after the prompt request arrived.
const refusePrompt = process.env.SMOKE_REFUSE_PROMPT === '1';
// 52-06: refuse only a marked prompt, so a chat can hold both a failed row and
// a live running turn for the restart-retained-work evidence.
const refuseText = process.env.SMOKE_REFUSE_TEXT ?? '';
const exitOnPrompt = process.env.SMOKE_EXIT_ON_PROMPT === '1';
// 52-03: a real crash (nonzero exit) after the prompt arrived, so the chat's
// lifecycle reaches "crashed" and the Reconnect row is reachable.
const crashOnPrompt = process.env.SMOKE_CRASH_ON_PROMPT === '1';
// 52-01: opt-in deterministic stall window — stay silent for N ms before the
// first accepted progress, so a running turn reaches possibly-stalled.
const progressDelayMs = Number(process.env.SMOKE_PROGRESS_DELAY_MS ?? '0');
// 52-03: opt-in restoration advertisement. `resume` advertises
// sessionCapabilities.resume, `load` advertises loadSession; both answer the
// matching request. The default initialization is unchanged.
// 47-09: navigation evidence mode — keeps a hold turn streaming on an 150 ms
// interval until cancel for the interleaved-stream oracle, and marks the raw
// sessionId each session/new returns.
const navigationMode = process.env.SMOKE_NAVIGATION === '1';
const restoreSession = process.env.SMOKE_RESTORE_SESSION;
const restoreFails = process.env.SMOKE_RESTORE_FAIL === '1';
// 52-06: deterministic restore outcomes — the session is gone on the agent
// side (-32002) or the agent demands authentication (-32000). Default answers
// stay the plain success above.
const restoreGone = process.env.SMOKE_RESTORE_GONE === '1';
const restoreAuth = process.env.SMOKE_RESTORE_AUTH === '1';
// 52-06: deterministic session/load replay — the real agent re-sends the
// retained conversation; N text chunks make "one row set" observable.
const restoreReplayChunks = Number(process.env.SMOKE_RESTORE_REPLAY_CHUNKS ?? '0');
// 50-01: opt-in session-controls fixture. The default agent advertises no
// options, so every existing spec keeps its provisional session-controls
// cluster. SMOKE_OPTIONS advertises select options through session/new,
// mirrors them with one authoritative update, and reports usage per prompt.
// 50-05: `SMOKE_OPTIONS=1` keeps the shipped three-value list; any other
// defined value is a comma list of advertised model values (`m1` withholds
// the rest) so a restart can prove an unadvertised favorite renders nothing.
const optionsSpec = process.env.SMOKE_OPTIONS;
const optionsMode = optionsSpec !== undefined;
// 50-05: opt-in slash fixture — the first prompt emits one
// available_commands_update; '' advertises the empty list, unset emits nothing.
const commandsSpec = process.env.SMOKE_COMMANDS;
let commandsAnnounced = false;
const legacyModes = process.env.SMOKE_MODES === '1';
const refusedValues = new Set((process.env.SMOKE_OPTIONS_REFUSE_VALUES ?? '').split(',').filter(value => value.length > 0));
const refuseModeSet = process.env.SMOKE_MODES_REFUSE === '1';
const sessionId = 'smoke-session';
let currentModel = process.env.SMOKE_OPTIONS_CURRENT ?? 'm1';
let currentMode = 'ask';

const MODEL_VALUES = [
  { value: 'm1', name: 'Model One' },
  { value: 'm2', name: 'Model Two' },
  { value: 'm3', name: 'Model Three' },
];

const advertisedModelValues = (): typeof MODEL_VALUES => {
  if (optionsSpec === undefined || optionsSpec === '1') return MODEL_VALUES;
  const wanted = new Set(optionsSpec.split(',').map(value => value.trim()).filter(value => value.length > 0));
  return MODEL_VALUES.filter(value => wanted.has(value.value));
};

const optionList = (model: string): SessionConfigOption[] => {
  const values = advertisedModelValues();
  const current = values.some(value => value.value === model) ? model : values[0]?.value ?? model;
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select' as const,
      currentValue: current,
      options: values.map(value => ({ value: value.value, name: value.name })),
    },
    {
      // Dependent option: the complete replacement list the agent returns after
      // a model change carries this cascade.
      id: 'thought',
      name: 'Thought',
      category: 'thought',
      type: 'select' as const,
      currentValue: current === 'm2' ? 'off' : 'on',
      options: [
        { value: 'on', name: 'On' },
        { value: 'off', name: 'Off' },
      ],
    },
  ];
};

/** One authoritative options/commands update after session/new — a real agent
 * reports its config options mid-session; the default fixture stays silent. */
const announceOptions = (): void => {
  setTimeout(() => {
    try {
      if (legacyModes) {
        void connection.client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: currentMode } });
        return;
      }
      void connection.client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: optionList(currentModel) } });
    } catch { /* the transport may already be gone */ }
  }, 30);
};

const app = agent({ name: 'installed-smoke' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, async () => {
    // Readiness signal for the lifetime test: visible while the delay is pending.
    mark('initialize-pending');
    if (delayInitializeMs > 0) await new Promise<void>(resolve => setTimeout(resolve, delayInitializeMs));
    process.stderr.write('smoke: initialize\n'); mark('initialize');
    const agentCapabilities = restoreSession === 'load'
      ? { loadSession: true }
      : restoreSession === 'resume'
        ? { sessionCapabilities: { resume: {} } }
        : {};
    return { protocolVersion: 1, agentCapabilities, agentInfo: { name: 'installed-smoke', version: '1' }, authMethods: [] };
  })
  .onRequest(methods.agent.session.new, async () => {
    if (delayNewMs > 0) await new Promise<void>(resolve => setTimeout(resolve, delayNewMs));
    process.stderr.write('smoke: session/new\n'); mark('session-new');
    if (navigationMode) mark('session-new-id:smoke-session');
    if (legacyModes) {
      announceOptions();
      return { sessionId, modes: { currentModeId: currentMode, availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'code', name: 'Code' }] } };
    }
    if (optionsMode) {
      announceOptions();
      return { sessionId, configOptions: optionList(currentModel) };
    }
    return { sessionId };
  })
  .onRequest(methods.agent.session.resume, async ({ params }) => {
    mark(navigationMode ? 'session-resume' : `session-resume:${params.sessionId}`);
    if (restoreGone) throw new RequestError(-32002, 'session not found', { sessionId: params.sessionId });
    if (restoreAuth) throw new RequestError(-32000, 'authentication required');
    if (restoreFails) throw new RequestError(-32603, 'smoke resume failed');
    return {};
  })
  .onRequest(methods.agent.session.load, async ({ params }) => {
    mark(navigationMode ? 'session-load' : `session-load:${params.sessionId}`);
    if (restoreGone) throw new RequestError(-32002, 'session not found', { sessionId: params.sessionId });
    if (restoreAuth) throw new RequestError(-32000, 'authentication required');
    if (restoreFails) throw new RequestError(-32603, 'smoke load failed');
    for (let index = 1; index <= restoreReplayChunks; index++) {
      await connection.client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'tool_call', toolCallId: `replay-${index}`, title: `Replayed fragment ${index}`, kind: 'other', status: 'completed', content: [], locations: [] },
      });
    }
    return {};
  })
  .onRequest(methods.agent.session.setConfigOption, async ({ params }) => {
    mark(`set-config-option:${JSON.stringify(params)}`);
    const value = params.value;
    if (typeof value !== 'string') throw new RequestError(-32602, 'boolean config options are not supported by this fixture');
    if (refusedValues.has(value)) throw new RequestError(-32602, 'model refused by the agent');
    currentModel = value;
    return { configOptions: optionList(currentModel) };
  })
  .onRequest(methods.agent.session.setMode, async ({ params }) => {
    mark(`set-mode:${JSON.stringify(params)}`);
    if (refuseModeSet) throw new RequestError(-32602, 'mode refused by the agent');
    currentMode = params.modeId;
    return {};
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId, prompt } }) => {
    const text = prompt.filter(block => block.type === 'text').map(block => block.type === 'text' ? block.text : '').join(' ');
    const update = (text: string) => connection.client.notify(methods.client.session.update, { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
    const chunk = (update: Record<string, unknown>) => connection.client.notify(methods.client.session.update, { sessionId, update });
    mark(`prompt-start:${text.slice(0, 40)}`);
    process.stderr.write('installed smoke stderr\n');
    if (commandsSpec !== undefined && !commandsAnnounced) {
      // 50-05: the session is bound by prompt time; never before session/new.
      commandsAnnounced = true;
      const names = commandsSpec.split(',').map(name => name.trim()).filter(name => name.length > 0);
      await connection.client.notify(methods.client.session.update, {
        sessionId,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: names.map(name => ({ name, description: 'Smoke command' })),
        },
      });
    }
    if (optionsMode) {
      // One real usage report per prompt: authoritative host facts only.
      await connection.client.notify(methods.client.session.update, {
        sessionId,
        update: { sessionUpdate: 'usage_update', used: 12345, size: 200000, cost: { amount: 0.25, currency: process.env.SMOKE_CURRENCY ?? 'USD' } },
      });
    }
    if (exitOnPrompt) {
      mark('prompt-exit');
      process.exit(0);
    }
    // Only the explicit crash prompt crashes; setup prompts in the same
    // session must still settle with rows before the restore window opens.
    if (crashOnPrompt && text.includes('die')) {
      mark('prompt-crash');
      process.exit(1);
    }
    if (refusePrompt || (refuseText.length > 0 && text.includes(refuseText))) {
      mark('prompt-refused');
      // Invalid params proves the request never ran (49 WR-01); an internal
      // error after the write is uncertain by contract.
      throw new RequestError(-32602, 'smoke refuses the prompt');
    }
    if (progressDelayMs > 0) {
      mark('prompt-progress-delayed');
      await new Promise<void>(resolve => setTimeout(resolve, progressDelayMs));
      await update('Deferred agent progress.');
      mark('prompt-progress-done');
      return { stopReason: 'end_turn' };
    }
    const promptDone = await runSmokePromptBranches({ text, chunk, update });
    if (promptDone !== undefined) return promptDone;
    if (text.includes('hold')) {
      if (navigationMode) {
        // 47-09 NAV-01: keep emitting chunks until cancel so two live roots can
        // be observed streaming independently (release one, the other continues).
        let cancelled = false;
        held.set(sessionId, () => { cancelled = true; });
        await update('Hold stream 1.');
        let count = 0;
        while (!cancelled) {
          await new Promise<void>(resolve => setTimeout(resolve, 150));
          if (cancelled) break;
          count += 1;
          await update(` Hold chunk ${count}.`);
        }
        held.delete(sessionId);
        return settleCancelledPrompt({ update, afterCancel: "late-update" });
      }
      const cancelled = new Promise<void>(resolve => { held.set(sessionId, resolve); });
      await update('Smoke stream 2.');
      await cancelled;
      held.delete(sessionId);
      // 40-13: truthful late updates after session/cancel, then a
      // deterministic settlement delay — Cancelling must persist until the
      // ACTUAL prompt response, never the cancel send.
      return settleCancelledPrompt({ update, afterCancel: "sleep" });
    }
    return finishSmokePrompt({ text, chunk, update, mark, connection, sessionId });
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => { mark('session-cancel'); held.get(params.sessionId)?.(); });
app.connect(ndJsonStream(Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>));
process.stdin.resume();
markSmokeStart(mark, ["pid", "argv"]);
mark('agent-started');
