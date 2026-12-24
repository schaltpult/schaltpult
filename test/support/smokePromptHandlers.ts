// Prompt-handler branches shared by the installed and navigation smoke agents,
// plus the explicit differences between them: the after-cancel settle step and
// the start markers.

import { methods, type AgentConnection } from '@agentclientprotocol/sdk/unstable';

type Mark = (line: string) => void;
type Update = (text: string) => void;
type Chunk = (update: Record<string, unknown>) => void;

/** Runs the rawframe/corpus/images/bulk branches, then the shared 300 ms warmup.
 *  Returns the terminal turn result when a branch matched. */
export async function runSmokePromptBranches(input: {
  text: string;
  chunk: Chunk;
  update: Update;
}): Promise<{ stopReason: 'end_turn' } | undefined> {
  const { text, chunk, update } = input;
  if (text.includes('rawframe:')) {
    // 45-04 test-only: one non-JSON transport line exercises the traffic
    // RAW fallback. It is never valid ACP and is answered with a JSON-RPC
    // parse error by the server's stream.
    process.stdout.write('not-json malformed traffic frame\n');
  }
  if (text.includes('corpus:')) {
    // 40-11-02: the shared semantic corpus — exact order, one turn.
    await chunk({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } });
    await chunk({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking 🤔 début' } });
    await chunk({ sessionUpdate: 'plan', entries: [] });
    await chunk({ sessionUpdate: 'plan', entries: [{ content: 'run-a --flag é', priority: 'high', status: 'in_progress' }, { content: 'run-b', priority: 'low', status: 'pending' }] });
    await chunk({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '```ts\nconst x = "fenced 🎉";\n```\n\n' } });
    await chunk({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'plain tail ¹²³' } });
    await chunk({ sessionUpdate: 'tool_call', toolCallId: 'smoke-tool', title: 'Smoke tool', kind: 'execute', status: 'in_progress', content: [{ type: 'text', text: 'tool body' }], locations: [] });
    await chunk({ sessionUpdate: 'tool_call_update', toolCallId: 'smoke-tool', status: 'completed' });
    await chunk({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after tool' } });
    return { stopReason: 'end_turn' };
  }
  if (text.includes('images:')) {
    // 40-11-02: agent image blocks from SMOKE_IMAGES (JSON [{data,mimeType}]).
    const blocks = JSON.parse(process.env.SMOKE_IMAGES ?? '[]') as { data: string; mimeType: string }[];
    for (const block of blocks) {
      // one content block per chunk (ContentChunk carries a single block)
      await chunk({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'img' } });
      await chunk({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: block.data, mimeType: block.mimeType } });
    }
    return { stopReason: 'end_turn' };
  }
  if (text.includes('bulk:')) {
    // 40-16-01 (G-CLOSEOUT): phase-sized image-bearing workload. One
    // validated 1×1 PNG per chunk keeps bytes real while exercising the
    // delivered snapshot/remount path at 500 items.
    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    for (let i = 0; i < 500; i++) {
      await chunk({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: png1x1, mimeType: 'image/png' } });
    }
    return { stopReason: 'end_turn' };
  }
  await update('Smoke stream 1. ');
  await new Promise<void>(resolve => setTimeout(resolve, 300));
  return undefined;
}

/** The post-hold prompt branches through `prompt-done`. */
export async function finishSmokePrompt(input: {
  text: string;
  chunk: Chunk;
  update: Update;
  mark: Mark;
  connection: AgentConnection;
  sessionId: string;
}): Promise<{ stopReason: 'end_turn' }> {
  const { text, chunk, update, mark, connection, sessionId } = input;
  await update('Smoke stream 2.');
  if (text.includes('child-permission')) {
    // 44-04 (SET-02): a real child-session permission proves the root-chat
    // override is inherited by descendants (never per-tab or per-child).
    const childId = 'smoke-child';
    await chunk({ sessionUpdate: 'subagent_update', sessionId: childId, title: 'Smoke child', state: { state: 'running' } });
    mark('child-announced');
    const answer = await connection.client.request(methods.client.session.requestPermission, {
      sessionId: childId,
      toolCall: { toolCallId: 'smoke-child-permission', title: 'Smoke child permission' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
    } as never);
    mark(`child-permission-answer:${answer.outcome.outcome}`);
    await update(` Child permission: ${answer.outcome.outcome}`);
  }
  if (text.includes('permission')) {
    // 40-12 tracer evidence: typed wire counts — one request, one response.
    mark('permission-request');
    const answer = await connection.client.request(methods.client.session.requestPermission, { sessionId, toolCall: { toolCallId: 'smoke-permission', title: 'Smoke permission' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] });
    mark(`permission-answer:${answer.outcome.outcome}`);
    await update(` Permission: ${answer.outcome.outcome}`);
  }
  const asked = /rule-request (\{.*\})/.exec(text)?.[1];
  if (asked !== undefined) {
    // The whole tool call is the test's: what an "always allow" rule compares.
    const { options, ...toolCall } = JSON.parse(asked) as { options?: unknown[] };
    const answer = await connection.client.request(methods.client.session.requestPermission, {
      sessionId,
      toolCall: { toolCallId: `rule-${Date.now()}`, title: 'Rule request', ...toolCall },
      options: options ?? [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
    } as never);
    mark(`rule-answer:${answer.outcome.outcome === 'selected' ? answer.outcome.optionId : 'cancelled'}`);
    await update(` Rule answer: ${answer.outcome.outcome}`);
  }
  if (text.includes('elicitation:')) {
    // 43-06: the installed smoke agent exercises the full root elicitation
    // lifecycle — one typed request, the explicit answer, and (URL only) the
    // separate completion notification. Markers are best-effort evidence.
    if (text.includes('elicitation:url')) {
      const elicitationId = 'smoke-elicitation-url';
      mark('elicitation-request');
      const answer = await connection.client.request(methods.client.elicitation.create, {
        sessionId,
        mode: 'url',
        message: 'Open the smoke target',
        url: 'https://example.com/smoke-elicitation',
        elicitationId,
      } as never);
      mark(`elicitation-answer:${JSON.stringify(answer)}`);
      connection.client.notify(methods.client.elicitation.complete, { elicitationId });
      mark('elicitation-complete');
      await update(' Elicitation: complete');
    } else {
      mark('elicitation-request');
      const answer = await connection.client.request(methods.client.elicitation.create, {
        sessionId,
        mode: 'form',
        message: 'Smoke elicitation form',
        requestedSchema: {
          type: 'object',
          properties: {
            note: { type: 'string', title: 'Note', default: 'smoke' },
            urgent: { type: 'boolean', title: 'Urgent', default: false },
            count: { type: 'integer', title: 'Count', minimum: 1, maximum: 5, default: 2 },
            priority: { type: 'string', title: 'Priority', enum: ['low', 'high'] },
          },
          required: ['note'],
        },
      } as never);
      mark(`elicitation-answer:${JSON.stringify(answer)}`);
      await update(' Elicitation: answered');
    }
  }
  mark('prompt-done');
  return { stopReason: 'end_turn' };
}

/** What either agent does after the cancel signal: always the late update, and
 *  the installed agent optionally sleeps `SMOKE_DELAY_CANCEL_MS` afterwards. */
export async function settleCancelledPrompt(input: {
  update: Update;
  afterCancel: "sleep" | "late-update";
}): Promise<{ stopReason: 'cancelled' }> {
  await input.update(' late update after cancel.');
  if (input.afterCancel === "sleep") {
    const delayCancelMs = Number(process.env.SMOKE_DELAY_CANCEL_MS ?? '0');
    if (delayCancelMs > 0) await new Promise<void>(resolve => setTimeout(resolve, delayCancelMs));
  }
  return { stopReason: 'cancelled' };
}

/** Emits the requested start markers in order (`pid`, then `argv`). */
export function markSmokeStart(mark: Mark, markerKeys: readonly ("pid" | "argv")[]): void {
  for (const key of markerKeys) {
    if (key === "pid") mark(`pid:${process.pid}`);
    else {
      // PAR-001 evidence: the exact literal argv this process received, as JSON.
      mark(`argv:${JSON.stringify(process.argv.slice(2))}`);
    }
  }
}
