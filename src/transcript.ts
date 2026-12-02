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

  reset(): void {
    this.buf = '';
    this.maybeDone = false;
  }

  feed(chunk: string): GibsonEvent[] {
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
      if (o.subtype === 'turn_duration') {
        this.maybeDone = false;
        out.push(WAITING);
      }
      return;
    }
    if (o.type !== 'user' && o.type !== 'assistant') return;
    const content = o.message?.content;

    if (o.type === 'user') {
      if (o.isMeta) return;
      if (typeof content === 'string') {
        const t = cleanPrompt(content);
        if (!t) return;
        this.maybeDone = false;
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
          const t = cleanPrompt(b.text);
          if (t) {
            any = true;
            out.push({ kind: 'prompt', text: t });
          }
        }
      }
      if (any) {
        this.maybeDone = false;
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
    if (asking || (stop === 'end_turn' && !tool)) {
      this.maybeDone = false;
      out.push(WAITING);
    } else {
      this.maybeDone = prose && !tool && !stop;
      out.push(RUNNING);
    }
  }
}
