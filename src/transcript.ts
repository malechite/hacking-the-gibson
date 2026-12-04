import * as os from 'node:os';
import * as path from 'node:path';
import type { GibsonEvent } from './events.ts';

/** Folder where Claude Code keeps the session transcripts for a workspace. */
export function projectDirFor(
  workspacePath: string,
  configDir: string = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
): string {
  return path.join(configDir, 'projects', workspacePath.replace(/[^a-zA-Z0-9]/g, '-'));
}

const RUNNING: GibsonEvent = { kind: 'state', state: 'running' };
const WAITING: GibsonEvent = { kind: 'state', state: 'waiting' };

/**
 * A background shell command may be a dev server that never exits, so it only keeps the flight going this long.
 * Background agents always finish, so they have no limit.
 */
export const SHELL_JOB_LIMIT_MS = 10 * 60 * 1000;

const tag = (text: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1].trim() ?? '';

/** Tools that stop and ask the user something. */
const ASKING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

export function summarizeTool(name: string, input: unknown): string {
  const inp = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof inp[k] === 'string' ? (inp[k] as string) : '');
  let out: string;
  switch (name) {
    case 'Bash':
      out = '$ ' + s('command');
      break;
    case 'Read':
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      out = `${name} ${s('file_path') || s('notebook_path')}`;
      break;
    case 'Grep':
    case 'Glob':
      out = `${name} ${s('pattern')}`;
      break;
    case 'Agent':
    case 'Task':
      out = `${name}: ${s('description')}`;
      break;
    case 'AskUserQuestion': {
      const qs = Array.isArray(inp.questions) ? (inp.questions as Record<string, unknown>[]) : [];
      const q = qs[0] ?? {};
      const opts = Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : [];
      const labels = opts.map((o, i) => `  ${i + 1}. ${String(o.label ?? '')}`);
      out = [String(q.question ?? 'Question for you'), ...labels].join('\n');
      break;
    }
    case 'ExitPlanMode':
      out = 'Plan ready for review';
      break;
    default: {
      const first = Object.values(inp).find((v) => typeof v === 'string') as string | undefined;
      out = first ? `${name} ${first}` : name;
    }
  }
  return clip(out.trim(), 300);
}

function cleanPrompt(raw: string): string {
  const t = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  // Slash-command plumbing, local command output, background task notices: not something the user typed.
  if (/^<(command-|local-command|task-notification|bash-|user-memory)/.test(t)) return '';
  if (t.startsWith('[SYSTEM NOTIFICATION')) return '';
  return clip(t, 600);
}

function resultText(block: Record<string, unknown>): string {
  const c = block.content;
  let text = '';
  if (typeof c === 'string') text = c;
  else if (Array.isArray(c)) {
    text = c
      .filter((b) => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('\n');
  }
  text = text.trim();
  if (!text) return '';
  const lines = text.split('\n');
  let out = lines.slice(0, 6).join('\n');
  if (lines.length > 6) out += '\n…';
  out = clip(out, 400);
  return block.is_error ? '✗ ' + out : out;
}

/**
 * Turns raw transcript text (JSON lines, possibly cut mid-line) into scene events.
 * A state event is emitted for every entry; the caller dedupes.
 */
export class TranscriptParser {
  private buf = '';
  /**
   * True when the last entry was assistant prose with no stop reason recorded.
   * The caller may treat a quiet period after that as the end of the turn.
   */
  maybeDone = false;
  /** Background agents and shell commands that were started and have not reported back yet. */
  private jobs = new Map<string, { shell: boolean; since: number }>();
  /** True while the last state we reported was the end of a turn (not a question). */
  private atRest = false;
  private now = 0;

  reset(): void {
    this.buf = '';
    this.maybeDone = false;
    this.jobs.clear();
    this.atRest = false;
  }

  /** Background jobs that still count as work in progress. */
  activeJobs(now: number = Date.now()): number {
    let n = 0;
    for (const j of this.jobs.values()) if (!j.shell || now - j.since < SHELL_JOB_LIMIT_MS) n++;
    return n;
  }

  /** The state for "Claude's turn is over": waiting for the user, unless background jobs are still running. */
  rest(now: number = Date.now()): GibsonEvent {
    const jobs = this.activeJobs(now);
    return jobs ? { kind: 'state', state: 'background', jobs } : WAITING;
  }

  private endTurn(out: GibsonEvent[]): void {
    this.maybeDone = false;
    this.atRest = true;
    out.push(this.rest(this.now));
  }

  /** A tool result that says a job went to the background, or that one was stopped. */
  private launched(result: unknown): void {
    if (!result || typeof result !== 'object') return;
    const r = result as Record<string, unknown>;
    if (r.isAsync === true && typeof r.agentId === 'string') {
      this.jobs.set(r.agentId, { shell: false, since: this.now });
    } else if (typeof r.backgroundTaskId === 'string') {
      this.jobs.set(r.backgroundTaskId, { shell: true, since: this.now });
    } else if (typeof r.task_id === 'string' && typeof r.message === 'string' && /stopped/i.test(r.message)) {
      this.finished(r.task_id, []);
    }
  }

  /** A `<task-notification>`: a background job reporting that it has ended. Progress notes carry no status. */
  private notice(text: string, out: GibsonEvent[]): boolean {
    const t = text.trimStart();
    if (!t.startsWith('<task-notification>')) return false;
    const id = tag(t, 'task-id');
    if (id && tag(t, 'status')) this.finished(id, out);
    return true;
  }

  /** A notification handed to Claude as a message: it is starting a turn to deal with it. */
  private delivered(text: string, out: GibsonEvent[]): void {
    if (!this.notice(text, out)) return;
    this.maybeDone = false;
    this.atRest = false;
    out.push(RUNNING);
  }

  private finished(id: string, out: GibsonEvent[]): void {
    if (!this.jobs.delete(id) || !this.atRest) return;
    if (this.activeJobs(this.now)) out.push(this.rest(this.now));
    // The last one is back. Claude normally picks up from here by itself; if nothing follows, the caller's
    // quiet period settles it as waiting.
    else this.maybeDone = true;
  }

  feed(chunk: string, now: number = Date.now()): GibsonEvent[] {
    this.now = now;
    this.buf += chunk;
    const out: GibsonEvent[] = [];
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      if (!line.trim()) continue;
      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      this.entry(obj, out);
    }
    return out;
  }

  private entry(obj: unknown, out: GibsonEvent[]): void {
    if (!obj || typeof obj !== 'object') return;
    const o = obj as Record<string, any>;
    if (o.isSidechain) return;

    if (o.type === 'system') {
      if (o.subtype === 'turn_duration') this.endTurn(out);
      return;
    }
    // Notifications are queued the moment a job ends, even if Claude is busy and reads them later.
    if (o.type === 'queue-operation') {
      if (o.operation === 'enqueue' && typeof o.content === 'string') this.notice(o.content, out);
      return;
    }
    if (o.type !== 'user' && o.type !== 'assistant') return;
    const content = o.message?.content;

    if (o.type === 'user') {
      if (o.isMeta) return;
      this.launched(o.toolUseResult);
      if (typeof content === 'string') {
        this.delivered(content, out);
        const t = cleanPrompt(content);
        if (!t) return;
        this.maybeDone = false;
        this.atRest = false;
        out.push({ kind: 'prompt', text: t }, RUNNING);
        return;
      }
      if (!Array.isArray(content)) return;
      let any = false;
      for (const b of content) {
        if (!b || typeof b !== 'object') continue;
        if (b.type === 'tool_result') {
          any = true;
          const t = resultText(b);
          if (t) out.push({ kind: 'result', text: t });
        } else if (b.type === 'text' && typeof b.text === 'string') {
          this.delivered(b.text, out);
          const t = cleanPrompt(b.text);
          if (t) {
            any = true;
            out.push({ kind: 'prompt', text: t });
          }
        }
      }
      if (any) {
        this.maybeDone = false;
        this.atRest = false;
        out.push(RUNNING);
      }
      return;
    }

    // assistant
    if (!Array.isArray(content)) return;
    let asking = false;
    let prose = false;
    let tool = false;
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        prose = true;
        out.push({ kind: 'text', text: b.text.trim() });
      } else if (b.type === 'tool_use' && typeof b.name === 'string') {
        tool = true;
        out.push({ kind: 'tool', text: summarizeTool(b.name, b.input) });
        if (ASKING_TOOLS.has(b.name)) asking = true;
      }
    }
    const stop = o.message?.stop_reason;
    if (asking) {
      this.maybeDone = false;
      this.atRest = false;
      out.push(WAITING);
    } else if (stop === 'end_turn' && !tool) {
      this.endTurn(out);
    } else {
      this.maybeDone = prose && !tool && !stop;
      this.atRest = false;
      out.push(RUNNING);
    }
  }
}
