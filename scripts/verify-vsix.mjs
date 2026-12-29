import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { posixQuote, toolInvocation } from './lib/exec.mjs';
import { readBuildVersion, vsixArtifactPath } from './package-version.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fields = ['operator', 'editor', 'editorVersion', 'platformDisplay', 'userDataDir', 'extensionsDir', 'workspaceDir', 'agentCommand', 'capture', 'artifact'];
const quote = posixQuote;
const within = (parent, child) => { const r = relative(parent, child); return r === '' || (!r.startsWith(`..${sep}`) && r !== '..' && !isAbsolute(r)); };

export function loadRoute(path) {
  const text = readFileSync(path, 'utf8');
  const block = /```json\s*\n([\s\S]*?)\n```/.exec(text);
  const route = JSON.parse(block ? block[1] : text);
  for (const field of fields) {
    if (typeof route[field] !== 'string' || !route[field].trim() || /[\r\n\0]/.test(route[field])) throw new Error(`missing or invalid ${field}`);
  }
  if (!Array.isArray(route.agentArgs) || route.agentArgs.some(a => typeof a !== 'string' || /[\r\n\0]/.test(a))) throw new Error('missing or invalid agentArgs');
  const dirs = ['userDataDir', 'extensionsDir', 'workspaceDir'].map(key => {
    const value = route[key];
    if (!isAbsolute(value)) throw new Error(`${key} must be absolute`);
    const real = realpathSync(value);
    if (!statSync(real).isDirectory() || real === sep || within(real, homedir()) || within(homedir(), real)) throw new Error(`${key} must be an isolated directory outside the home directory`);
    return real;
  });
  for (let i = 0; i < dirs.length; i++) for (let j = i + 1; j < dirs.length; j++) {
    if (within(dirs[i], dirs[j]) || within(dirs[j], dirs[i])) throw new Error('isolated directories must be disjoint');
  }
  for (const key of ['editor', 'agentCommand', 'artifact']) if (!isAbsolute(route[key])) throw new Error(`${key} must be absolute`);
  return route;
}

export function readiness(route) {
  const editor = quote(route.editor), user = quote(route.userDataDir), ext = quote(route.extensionsDir);
  return [`Install: ${editor} --user-data-dir ${user} --extensions-dir ${ext} --install-extension ${quote(route.artifact)} --force`,
    `Launch: ${editor} --user-data-dir ${user} --extensions-dir ${ext} ${quote(route.workspaceDir)}`,
    `Agent argv: ${[route.agentCommand, ...route.agentArgs].map(quote).join(' ')}`,
    'RESULT: UNPERFORMED — readiness is not installed smoke; record date, revision, hash, operator and each checklist outcome.'].join('\n');
}

export function hashArtifact(path) { return createHash('sha256').update(readFileSync(path)).digest('hex'); }
export function runFinal(route, run = spawnSync) {
  const steps = [['npm', ['run', 'typecheck']], ['npm', ['run', 'test:unit:all']], ['npm', ['run', 'package']], ['npm', ['run', 'test:unit:all']]];
  for (let i = 0; i < steps.length; i++) {
    const [cmd, args] = steps[i];
    const invocation = toolInvocation(cmd, args, { root });
    const result = run(invocation.command, invocation.args, {
      cwd: root,
      stdio: 'inherit',
      ...(invocation.shell !== undefined ? { shell: invocation.shell } : {}),
      env: { ...process.env, ...(i === 3 ? { ACP_VERIFY_PACKAGE: '1' } : {}) },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }
  const version = readBuildVersion(root);
  if (!/^\d+\.\d+\.\d+$/.test(version) || resolve(route.artifact) !== resolve(vsixArtifactPath(root, version))) throw new Error('artifact must be the freshly packaged VSIX');
  const revision = run('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (revision.error) throw revision.error;
  if (revision.status !== 0) return revision.status ?? 1;
  console.log(JSON.stringify({ status: 'UNPERFORMED', revision: revision.stdout.trim(), artifact: route.artifact, sha256: hashArtifact(route.artifact), node: process.version, editor: route.editor, editorVersion: route.editorVersion, operator: route.operator, platformDisplay: route.platformDisplay, userDataDir: route.userDataDir, extensionsDir: route.extensionsDir, workspaceDir: route.workspaceDir, capture: route.capture }, null, 2));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, flag, path, ...extra] = process.argv.slice(2);
    if (!['readiness', 'final'].includes(mode) || flag !== '--route' || !path || extra.length) throw new Error('usage: node scripts/verify-vsix.mjs readiness|final --route ROUTE');
    const route = loadRoute(path);
    if (mode === 'readiness') console.log(readiness(route));
    else process.exitCode = runFinal(route);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
