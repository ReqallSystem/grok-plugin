import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openStore } from '../scripts/lib/file-state.mjs';
import { handle, stateDir, status } from '../scripts/lib/hooks.mjs';
import { fakeReqall, saved, testEnv } from './fake-reqall.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

/** A Grok session: every call goes through a fresh handler, as in separate processes. */
function session(t, { env = {}, reqall = {} } = {}) {
  const data = mkdtempSync(join(tmpdir(), 'reqall-grok-test-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const fake = fakeReqall(reqall);
  const options = { env: testEnv({ GROK_PLUGIN_DATA: data, ...env }), fetch: fake.fetch };
  const fire = (event, fields = {}) => handle({ hook_event_name: event, sessionId: 's1', cwd: '/tmp', ...fields }, options);
  const child = { sessionId: 'c1', subagentType: 'general-purpose' };
  return {
    data, fake, options, fire, child,
    say: (prompt, fields) => fire('UserPromptSubmit', { prompt, ...fields }),
    pre: async (toolName, toolInput = {}, fields) => (await fire('PreToolUse', { toolName, toolInput, ...fields }))?.hookSpecificOutput?.additionalContext,
    post: (toolName, toolInput = {}, toolResult = {}, fields = {}) => fire('PostToolUse', { toolName, toolInput, toolResult, ...fields }),
    stop: (fields) => fire('Stop', { reason: 'end_turn', ...fields }),
    save: (record) => {
      const wrapped = { tool_name: 'reqall__remember', tool_input: { kind: record.kind } };
      return fire('PostToolUse', {
        toolName: 'reqall__remember', toolInput: wrapped, toolResult: { type: 'MCP', output: { OkayOutput: saved(record).content[0].text } },
      });
    },
  };
}

test('prompt context waits for the first tool call, because Grok drops prompt hook output', async (t) => {
  const s = session(t);
  assert.equal(await s.say('Add CSV export to widgets'), undefined);
  const context = await s.pre('list_dir', { target_directory: '.' });
  assert.match(context, /project_name="acme\/widgets".*session_id="grok:[0-9a-f]{32}".*#7 spec\/open/s);
  assert.ok(context.length <= 9_900);
  assert.equal(await s.pre('list_dir', {}), undefined, 'delivered once');
});

test('context from a turn without tool calls is kept for the next', async (t) => {
  const s = session(t);
  await s.say('Explain the export design');
  await s.say('ok');
  await s.say('Now implement it');
  assert.match(await s.pre('read_file', { target_file: '/tmp/other.md' }), /### Procedures/);
});

test('files get a note before their first read or edit', async (t) => {
  const s = session(t);
  await s.say('Add CSV export');
  assert.match(await s.pre('search_replace', { file_path: '/tmp/src/export.ts' }), /^\[reqall\] Records about src\/export\.ts/);
  assert.equal(await s.pre('search_replace', { file_path: '/tmp/src/export.ts' }), undefined);
});

test('Stop holds the turn only while work is unsaved', async (t) => {
  const s = session(t);
  await s.say('Refactor the exporter');
  await s.post('run_terminal_command', { command: 'git status' });
  assert.equal(await s.stop(), undefined);
  await s.post('search_replace', { file_path: 'a.ts' });
  assert.equal(await s.stop({ reason: 'shutdown' }), undefined, 'the session is over');
  assert.equal(await s.stop({ backgroundTasks: [{ type: 'subagent' }] }), undefined, 'wakes again');
  const held = await s.stop();
  assert.equal(held.decision, 'block');
  assert.match(held.reason, /a\.ts.*reqall:persist/s);
  assert.equal(await s.stop({ stopHookActive: true }), undefined, 'once');
  await s.post('search_replace', { file_path: 'b.ts' });
  await s.save({ id: 9, kind: 'work', status: 'resolved', title: 'W' });
  await s.say('Next');
  assert.equal(await s.stop(), undefined, 'saved');
  const off = session(t, { env: { REQALL_AUTO_PERSIST: 'off' } });
  await off.say('Refactor');
  await off.post('write', { file_path: 'a.ts' });
  assert.equal(await off.stop(), undefined);
});

test('a subagent gets the binding, and its work counts for the session that started it', async (t) => {
  const s = session(t);
  await s.say('Refactor');
  const note = await s.fire('SubagentStart', { subagentId: 'c1', subagentType: 'general-purpose' });
  assert.match(note.hookSpecificOutput.additionalContext, /project_name="acme\/widgets"/);
  await s.say('Do part of it', s.child);
  assert.equal(await s.pre('write', { file_path: 'c.ts' }, s.child), undefined, 'the parent\'s context is not used up');
  await s.post('write', { file_path: 'c.ts' }, {}, s.child);
  assert.equal(await s.stop(s.child), undefined);
  await s.fire('SessionEnd', s.child);
  assert.match(await s.pre('list_dir'), /### Relevant records/);
  assert.match((await s.stop()).reason, /c\.ts/);
});

test('compaction hands over what is owed, then the full context', async (t) => {
  const s = session(t);
  await s.say('Implement the exporter');
  await s.pre('list_dir');
  await s.post('write', { file_path: 'a.ts' });
  await s.fire('PostCompact');
  assert.match(await s.pre('list_dir'), /Not saved yet: a\.ts/);
  await s.say('Continue with it');
  assert.match(await s.pre('list_dir'), /### Procedures/);
});

test('state is private, is removed with the session, and is pruned', async (t) => {
  const s = session(t);
  await s.say('Refactor');
  await s.post('run_terminal_command', { command: 'curl -H "Authorization: hunter2" https://x' });
  const dir = stateDir(s.options.env);
  const files = () => readdirSync(dir).filter((name) => !name.startsWith('tools-'));
  assert.equal(files().length, 1);
  assert.doesNotMatch(files()[0], /s1/);
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, files()[0])).mode & 0o777, 0o600);
  for (const name of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, name), 'utf8'), /hunter2|rq_test/);
  await s.fire('SessionEnd');
  assert.equal(files().length, 0);
  assert.equal(s.fake.named('unsubscribe_project').length, 1);
  await s.say('Refactor', { sessionId: 'old' });
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000);
  utimesSync(join(dir, files()[0]), old, old);
  await s.fire('SessionStart');
  assert.equal(files().length, 0);
});

test('parallel hooks do not lose each other\'s updates', async (t) => {
  const s = session(t);
  await s.say('Refactor');
  await Promise.all(Array.from({ length: 10 }, (_, i) => s.post('write', { file_path: `f${i}.ts` })));
  assert.equal(openStore(stateDir(s.options.env)).read('s1').work.length, 10);
});

test('without a key or without Reqall the agent is told, and nothing breaks', async (t) => {
  const keyless = session(t, { env: { REQALL_API_KEY: '' } });
  await keyless.say('Refactor');
  assert.match(await keyless.pre('list_dir'), /Run reqall:context/);
  assert.equal(keyless.fake.calls.length, 0);
  assert.match(await status('s1', keyless.options), /no REQALL_API_KEY.*Project: acme\/widgets/s);
  const down = session(t, { reqall: { fail: true } });
  await down.say('Refactor');
  assert.match(await down.pre('list_dir'), /tell the user that memory was not used/);
  assert.match(await status('s1', down.options), /could not be reached/);
});

test('the scripts run as Grok runs them, and fail open', (t) => {
  const data = mkdtempSync(join(tmpdir(), 'reqall-grok-test-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const run = (script, input, env = {}, args = []) => spawnSync(process.execPath, [join(ROOT, 'scripts', script), ...args], {
    input, encoding: 'utf8', env: { PATH: process.env.PATH, GROK_PLUGIN_DATA: data, ...env },
  });
  const event = (name, fields) => JSON.stringify({ hook_event_name: name, sessionId: 's1', cwd: ROOT, ...fields });
  assert.equal(run('reqall-hook.mjs', event('UserPromptSubmit', { prompt: 'Refactor it' })).stdout, '');
  assert.match(run('reqall-hook.mjs', event('PreToolUse', { toolName: 'grep' })).stdout, /^\{"hookSpecificOutput"/);
  for (const bad of ['', 'not json', '{}', '[]']) {
    const result = run('reqall-hook.mjs', bad);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
  }
  assert.match(run('reqall-status.mjs', '', {}, ['s1', data]).stdout, /^The plugin has no REQALL_API_KEY/);
  assert.equal(run('auth-headers.mjs', '').stdout, '{}\n');
  assert.equal(run('auth-headers.mjs', '', { REQALL_API_KEY: 'rq_x' }).stdout, '{"Authorization":"Bearer rq_x"}\n');
});

test('manifests agree, and hooks use only what Grok reads', () => {
  assert.equal(readJson('plugin.json').version, readJson('package.json').version);
  const { hooks } = readJson('hooks/hooks.json');
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SubagentStart', 'PostCompact', 'Stop', 'SessionEnd']);
  for (const [{ hooks: [hook] }] of Object.values(hooks)) {
    assert.deepEqual(Object.keys(hook), ['type', 'command', 'timeout'], 'Grok reports any other field as a load error');
  }
  const matcher = new RegExp(hooks.PostToolUse[0].matcher);
  for (const tool of ['write', 'search_replace', 'run_terminal_command', 'reqall__remember']) assert.match(tool, matcher);
  for (const tool of ['read_file', 'grep', 'github__search']) assert.doesNotMatch(tool, matcher);
  const server = readJson('.mcp.json').mcpServers.reqall;
  assert.equal(server.url, '${REQALL_URL:-https://www.reqall.net}/mcp');
  assert.equal(server.headers, undefined, 'a header would switch off Grok\'s own sign-in');
  for (const file of ['commands', 'hooks', 'scripts', 'skills', '.mcp.json']) {
    assert.ok(readJson('package.json').files.includes(file) && existsSync(join(ROOT, file)));
  }
});

test('a slow lookup holds up no other hook, and a held lock is never written over', async (t) => {
  const s = session(t);
  const store = openStore(stateDir(s.options.env));
  const { fetch } = s.options;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  s.options.fetch = async (...args) => { await gate; return fetch(...args); };
  const prompt = s.say('Add CSV export');
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  await store.update('s1', (state) => { state.work.push('meanwhile'); });
  release();
  await prompt;
  assert.deepEqual(store.read('s1').work, ['meanwhile']);
  assert.equal(store.read('s1').contextFor, 'acme/widgets');
  const impatient = openStore(stateDir(s.options.env), { waitMs: 30 });
  let done;
  const holder = store.update('s1', () => { done = impatient.update('s1', () => 'ran'); });
  await holder;
  assert.equal(await done, 'ran', 'waits for the lock');
  const lock = readdirSync(stateDir(s.options.env)).find((name) => name.endsWith('.json') && !name.startsWith('tools-')).concat('.lock');
  mkdirSync(join(stateDir(s.options.env), lock));
  assert.equal(await impatient.update('s1', () => 'ran'), undefined);
});
