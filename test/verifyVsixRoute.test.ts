import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

describe('installed VSIX route helper', () => {
  const script = resolve('scripts/verify-vsix.mjs');
  let dir: string;
  let route: Record<string, unknown>;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vsix-route-'));
    for (const name of ['user', 'ext', 'workspace']) mkdirSync(join(dir, name));
    route = { operator: 'Owner', editor: "/editor's path", editorVersion: '1', platformDisplay: 'display', userDataDir: join(dir, 'user'), extensionsDir: join(dir, 'ext'), workspaceDir: join(dir, 'workspace'), agentCommand: '/node', agentArgs: ["/agent's file"], artifact: '/artifact.vsix', capture: 'transfer' };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  function invoke(value: object) {
    const path = join(dir, 'route.json'); writeFileSync(path, JSON.stringify(value));
    return spawnSync(process.execPath, [script, 'readiness', '--route', path], { encoding: 'utf8' });
  }
  it('prints quoted isolated commands and an unperformed result', () => {
    const result = invoke(route); assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /--user-data-dir/); assert.match(result.stdout, /--extensions-dir/);
    assert.ok(result.stdout.includes("'/editor'\\''s path'")); assert.match(result.stdout, /UNPERFORMED/);
  });
  it('rejects missing, overlapping, home and symlinked regular paths', () => {
    assert.notEqual(invoke({ ...route, operator: '' }).status, 0);
    assert.notEqual(invoke({ ...route, workspaceDir: route.userDataDir }).status, 0);
    assert.notEqual(invoke({ ...route, userDataDir: homedir() }).status, 0);
    symlinkSync(homedir(), join(dir, 'link'));
    assert.notEqual(invoke({ ...route, userDataDir: join(dir, 'link') }).status, 0);
    assert.notEqual(invoke({ ...route, agentArgs: 'bad' }).status, 0);
  });
  it('propagates subprocess failure and hashes the exact artifact', async () => {
    const helper = await import(script);
    const artifact = join(dir, 'file.vsix'); writeFileSync(artifact, 'abc');
    assert.equal(helper.hashArtifact(artifact), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    let calls = 0;
    assert.equal(helper.runFinal({ ...route, artifact }, () => { calls++; return { status: 17 }; }), 17);
    assert.equal(calls, 1);
  });
  it('serves streaming, permission and cancellation over stdio and retires', async function () {
    this.timeout(10000);
    const child = spawn(process.execPath, [resolve('dist-test/test/support/installedSmokeAgent.js')], { stdio: 'pipe' });
    try {
      const lines = createInterface({ input: child.stdout });
      const queue: any[] = [];
      let wake = () => {};
      lines.on('line', line => { queue.push(JSON.parse(line)); wake(); });
      const next = async (predicate: (frame: any) => boolean): Promise<any> => {
        for (;;) {
          const index = queue.findIndex(predicate);
          if (index >= 0) return queue.splice(index, 1)[0];
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`fixture response missing: ${JSON.stringify(queue)}`)), 3000);
            wake = () => { clearTimeout(timer); resolve(); };
          });
        }
      };
      const send = (frame: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
      send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
      await next(frame => frame.id === 1);
      send({ id: 2, method: 'session/new', params: { cwd: dir, mcpServers: [] } });
      const sessionId = (await next(frame => frame.id === 2)).result.sessionId;
      send({ id: 3, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'permission' }] } });
      await next(frame => frame.method === 'session/update' && frame.params.update.content?.text === 'Smoke stream 1. ');
      await next(frame => frame.method === 'session/update' && frame.params.update.content?.text === 'Smoke stream 2.');
      const request = await next(frame => frame.method === 'session/request_permission');
      send({ id: request.id, result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
      assert.equal((await next(frame => frame.id === 3)).result.stopReason, 'end_turn');
      send({ id: 4, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'hold' }] } });
      await next(frame => frame.method === 'session/update' && frame.params.update.content?.text === 'Smoke stream 2.');
      send({ method: 'session/cancel', params: { sessionId } });
      assert.equal((await next(frame => frame.id === 4)).result.stopReason, 'cancelled');
    } finally {
      child.kill();
      await new Promise<void>(resolve => child.once('close', () => resolve()));
    }
  });
});
