import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { hookLineToEvent, mergeHooks, stripHooks } from '../src/hooks.ts';
import { DirFollower } from '../src/tail.ts';
import { projectDirFor, SHELL_JOB_LIMIT_MS, summarizeTool, TranscriptParser } from '../src/transcript.ts';
import { wrap, wrapClamped } from '../webview/wrap.ts';

const line = (o: unknown) => JSON.stringify(o) + '\n';
const user = (content: unknown, extra = {}) => line({ type: 'user', message: { role: 'user', content }, ...extra });
const assistant = (content: unknown[], stop_reason: string | null = 'tool_use') =>
  line({ type: 'assistant', message: { role: 'assistant', content, stop_reason } });

test('projectDirFor matches how Claude Code names project folders', () => {
  assert.equal(
    projectDirFor('/Users/me/Projects/hacking-the-gibson', '/cfg'),
    path.join('/cfg', 'projects', '-Users-me-Projects-hacking-the-gibson'),
  );
});

test('a turn: prompt, tool call, result, final answer', () => {
  const p = new TranscriptParser();
  const events = p.feed(
    user('fix the bug') +
      assistant([{ type: 'thinking', thinking: '' }]) +
      assistant([{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }]) +
      user([{ type: 'tool_result', content: 'ok\n2 passing' }]) +
      assistant([{ type: 'text', text: 'All fixed.' }], 'end_turn'),
  );
  assert.deepEqual(events, [
    { kind: 'prompt', text: 'fix the bug' },
    { kind: 'state', state: 'running' },
    { kind: 'state', state: 'running' },
    { kind: 'tool', text: '$ npm test' },
    { kind: 'state', state: 'running' },
    { kind: 'result', text: 'ok\n2 passing' },
    { kind: 'state', state: 'running' },
    { kind: 'text', text: 'All fixed.' },
    { kind: 'state', state: 'waiting' },
  ]);
  assert.equal(p.maybeDone, false);
});

test('lines split across chunks are joined; junk and unknown entries are ignored', () => {
  const p = new TranscriptParser();
  const full = assistant([{ type: 'text', text: 'héllo' }], 'end_turn');
  assert.deepEqual(p.feed(full.slice(0, 20)), []);
  assert.deepEqual(p.feed(full.slice(20, 40)), []);
  const out = p.feed(full.slice(40) + 'not json\n' + line({ type: 'attachment' }) + line({ type: 'mode' }));
  assert.deepEqual(out, [
    { kind: 'text', text: 'héllo' },
    { kind: 'state', state: 'waiting' },
  ]);
});

test('questions to the user pause immediately', () => {
  const p = new TranscriptParser();
  const out = p.feed(
    assistant([
      {
        type: 'tool_use',
        name: 'AskUserQuestion',
        input: { questions: [{ question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }] },
      },
    ]),
  );
  assert.deepEqual(out, [
    { kind: 'tool', text: 'Which one?\n  1. A\n  2. B' },
    { kind: 'state', state: 'waiting' },
  ]);
});

test('subagent chatter, meta entries and command plumbing are not shown', () => {
  const p = new TranscriptParser();
  const out = p.feed(
    line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'sub' }] } }) +
      user('hidden', { isMeta: true }) +
      user('<command-name>/clear</command-name>') +
      user('<system-reminder>secret</system-reminder>'),
  );
  assert.deepEqual(out, []);
});

test('prose with no stop reason is flagged as possibly the end of the turn', () => {
  const p = new TranscriptParser();
  p.feed(assistant([{ type: 'text', text: 'thinking out loud' }], null));
  assert.equal(p.maybeDone, true);
  p.feed(assistant([{ type: 'tool_use', name: 'Read', input: { file_path: '/a' } }], null));
  assert.equal(p.maybeDone, false);
});

test('long tool output is cut to a few lines; errors are marked', () => {
  const p = new TranscriptParser();
  const many = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
  const [r1, , r2] = p.feed(
    user([{ type: 'tool_result', content: [{ type: 'text', text: many }] }]) +
      user([{ type: 'tool_result', content: 'boom', is_error: true }]),
  );
  assert.equal(r1.kind === 'result' && r1.text.split('\n').length, 7);
  assert.deepEqual(r2, { kind: 'result', text: '✗ boom' });
});

test('summarizeTool', () => {
  assert.equal(summarizeTool('Edit', { file_path: 'src/a.ts' }), 'Edit src/a.ts');
  assert.equal(summarizeTool('Grep', { pattern: 'foo' }), 'Grep foo');
  assert.equal(summarizeTool('Mystery', { n: 1 }), 'Mystery');
  assert.equal(summarizeTool('Bash', { command: 'x'.repeat(500) }).length, 300);
});

test('DirFollower delivers only new text and follows a newer session', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gibson-'));
  const a = path.join(dir, 'a.jsonl');
  fs.writeFileSync(a, 'old history\n');
  const got: [string, boolean][] = [];
  const f = new DirFollower(dir, (text, switched) => got.push([text, switched]));
  const scan = () => {
    for (let i = 0; i < 8; i++) f.poll(); // one full scan every 8 polls
  };
  f.poll();
  assert.deepEqual(got, []);
  fs.appendFileSync(a, 'one\n');
  scan();
  assert.deepEqual(got, [['one\n', true]]);
  fs.appendFileSync(a, 'two\n');
  f.poll(); // quick path: followed file only
  assert.deepEqual(got[1], ['two\n', false]);
  fs.writeFileSync(path.join(dir, 'b.jsonl'), 'fresh\n');
  scan();
  assert.deepEqual(got[2], ['fresh\n', true]);
  fs.rmSync(dir, { recursive: true });
});

test('hooks are merged without disturbing others, and removed cleanly', () => {
  const mine = { hooks: [{ type: 'command', command: 'echo hi' }] };
  const before = { model: 'x', hooks: { Stop: [mine] } };
  const merged = mergeHooks(before, 'node "/home/u/.hacking-the-gibson/hook.js"');
  assert.equal(merged.hooks.Stop.length, 2);
  assert.equal(merged.hooks.PermissionRequest.length, 1);
  assert.equal(mergeHooks(merged, 'node "/home/u/.hacking-the-gibson/hook.js"').hooks.Stop.length, 2);
  assert.deepEqual(stripHooks(merged), before);
  assert.deepEqual(stripHooks(mergeHooks({})), {});
  assert.deepEqual(before, { model: 'x', hooks: { Stop: [mine] } }); // input untouched
});

test('hook events map to state, and only for this workspace', () => {
  const ws = '/w/proj';
  const ev = (o: object) => hookLineToEvent(JSON.stringify(o), ws);
  assert.deepEqual(ev({ event: 'PermissionRequest', cwd: ws, tool: 'Bash' }), {
    kind: 'state',
    state: 'waiting',
    reason: 'Permission needed: Bash',
  });
  assert.deepEqual(ev({ event: 'UserPromptSubmit', cwd: ws + '/sub' }), { kind: 'state', state: 'running' });
  assert.equal(ev({ event: 'Stop', cwd: '/w/project-other' }), null);
  assert.equal(ev({ event: 'Notification', cwd: ws, type: 'auth_success' }), null);
  assert.equal(hookLineToEvent('garbage', ws), null);
});

test('wrap', () => {
  assert.deepEqual(wrap('the quick brown fox', 10), ['the quick', 'brown fox']);
  assert.deepEqual(wrap('a\n\n\n\nb\n', 10), ['a', '', 'b']);
  assert.deepEqual(wrap('x'.repeat(25), 10), ['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
  assert.deepEqual(wrapClamped('a\nb\nc\nd', 10, 3), ['a', 'b', '…']);
});

const launchAgent = (agentId: string) =>
  user([{ type: 'tool_result', content: 'Async agent launched successfully.' }], {
    toolUseResult: { isAsync: true, status: 'async_launched', agentId },
  });
const launchShell = (backgroundTaskId: string) =>
  user([{ type: 'tool_result', content: 'Command running in background' }], { toolUseResult: { backgroundTaskId } });
const notification = (id: string, status = 'completed') =>
  `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>finished</summary>\n</task-notification>`;
const enqueue = (content: string) => line({ type: 'queue-operation', operation: 'enqueue', content });
const done = (text: string) => assistant([{ type: 'text', text }], 'end_turn');
const states = (events: { kind: string }[]) => events.filter((e) => e.kind === 'state');
const bg = (jobs: number) => ({ kind: 'state', state: 'background', jobs });
const waiting = { kind: 'state', state: 'waiting' };
const running = { kind: 'state', state: 'running' };

test('ending a turn with background agents out keeps the flight going until the last reports back', () => {
  const p = new TranscriptParser();
  assert.deepEqual(states(p.feed(launchAgent('a1') + launchAgent('a2') + done('Two explorations are running.'))), [
    running,
    running,
    bg(2),
  ]);

  // First one back: Claude takes a short turn, and is still waiting on the other.
  assert.deepEqual(states(p.feed(enqueue(notification('a1')))), [bg(1)]);
  assert.deepEqual(states(p.feed(user(notification('a1')) + done('One is back; still waiting on the other.'))), [
    running,
    bg(1),
  ]);

  // Last one back. If it is never handed to Claude, a quiet period settles it as waiting.
  assert.deepEqual(p.feed(enqueue(notification('a2'))), []);
  assert.equal(p.maybeDone, true);
  assert.deepEqual(p.rest(), waiting);
  // Normally it is handed over at once, and Claude takes its turn.
  assert.deepEqual(p.feed(user(notification('a2'))), [running]);
  assert.equal(p.maybeDone, false);
  assert.deepEqual(states(p.feed(done('Here is the plan.'))), [waiting]);
});

test('a notification that arrives while Claude is working is counted without changing state', () => {
  const p = new TranscriptParser();
  p.feed(launchAgent('a1'));
  assert.deepEqual(p.feed(enqueue(notification('a1', 'failed'))), []);
  assert.equal(p.maybeDone, false);
  assert.deepEqual(states(p.feed(done('Done.'))), [waiting]);
});

test('a progress notification with no status does not end the job', () => {
  const p = new TranscriptParser();
  p.feed(launchAgent('a1') + done('Running.'));
  assert.deepEqual(p.feed(enqueue('<task-notification>\n<task-id>a1</task-id>\n<summary>50%</summary>')), []);
  assert.equal(p.activeJobs(), 1);
});

test('a question pauses the flight even with background jobs out', () => {
  const p = new TranscriptParser();
  const events = p.feed(
    launchAgent('a1') + assistant([{ type: 'tool_use', name: 'AskUserQuestion', input: { questions: [] } }]),
  );
  assert.deepEqual(states(events).at(-1), waiting);
});

test('a background shell command counts for a limited time; a stopped one not at all', () => {
  const p = new TranscriptParser();
  const t0 = 1_000_000;
  assert.deepEqual(states(p.feed(launchShell('b1') + done('Build started.'), t0)).at(-1), bg(1));
  assert.deepEqual(p.rest(t0 + SHELL_JOB_LIMIT_MS - 1), bg(1));
  assert.deepEqual(p.rest(t0 + SHELL_JOB_LIMIT_MS), waiting);

  const q = new TranscriptParser();
  q.feed(launchShell('b2'));
  q.feed(
    user([{ type: 'tool_result', content: 'stopped' }], {
      toolUseResult: { message: 'Successfully stopped task: b2 (npm run dev)', task_id: 'b2', task_type: 'local_bash' },
    }),
  );
  assert.deepEqual(states(q.feed(done('Stopped the server.'))), [waiting]);
});

test('reset forgets background jobs', () => {
  const p = new TranscriptParser();
  p.feed(launchAgent('a1'));
  p.reset();
  assert.deepEqual(states(p.feed(done('Hi.'))), [waiting]);
});

test('Stop and idle hooks mark the end of a turn; a permission prompt does not', () => {
  const hook = (o: object) => hookLineToEvent(JSON.stringify({ cwd: '/w', ...o }), '/w');
  assert.equal((hook({ event: 'Stop' }) as any).turnEnd, true);
  assert.equal((hook({ event: 'Notification', type: 'idle_prompt', message: 'x' }) as any).turnEnd, true);
  assert.equal((hook({ event: 'PermissionRequest', tool: 'Bash' }) as any).turnEnd, undefined);
});
