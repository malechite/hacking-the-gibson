import * as os from 'node:os';
import * as path from 'node:path';
import type { GibsonEvent } from './events.ts';

export const HOOK_DIR = path.join(os.homedir(), '.hacking-the-gibson');
export const HOOK_SCRIPT = path.join(HOOK_DIR, 'hook.js');
export const HOOK_EVENTS_FILE = path.join(HOOK_DIR, 'events.jsonl');
export const HOOK_EVENTS = ['Notification', 'Stop', 'UserPromptSubmit', 'PermissionRequest'] as const;

const MARKER = '.hacking-the-gibson';

export function hookCommand(scriptPath: string = HOOK_SCRIPT): string {
  return `node "${scriptPath}"`;
}

type Settings = Record<string, any>;

function isOurs(group: any): boolean {
  return (
    Array.isArray(group?.hooks) &&
    group.hooks.some((h: any) => typeof h?.command === 'string' && h.command.includes(MARKER))
  );
}

/** Returns a copy of `settings` without our hooks. Other hooks are untouched. */
export function stripHooks(settings: Settings): Settings {
  const out: Settings = { ...settings };
  if (!out.hooks || typeof out.hooks !== 'object') return out;
  const hooks: Settings = { ...out.hooks };
  for (const ev of Object.keys(hooks)) {
    if (!Array.isArray(hooks[ev])) continue;
    const kept = hooks[ev].filter((g: any) => !isOurs(g));
    if (kept.length) hooks[ev] = kept;
    else delete hooks[ev];
  }
  if (Object.keys(hooks).length) out.hooks = hooks;
  else delete out.hooks;
  return out;
}

/** Returns a copy of `settings` with our hooks added (replacing any earlier copy of them). */
export function mergeHooks(settings: Settings, command: string = hookCommand()): Settings {
  const out = stripHooks(settings);
  const hooks: Settings = { ...(out.hooks ?? {}) };
  for (const ev of HOOK_EVENTS) {
    hooks[ev] = [...(hooks[ev] ?? []), { hooks: [{ type: 'command', command }] }];
  }
  out.hooks = hooks;
  return out;
}

const WAITING_NOTIFICATIONS = new Set([
  'permission_prompt',
  'idle_prompt',
  'elicitation_dialog',
  'elicitation_url_dialog',
  'agent_needs_input',
]);

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Maps one line written by media/hook.js to a state change, or null if it is not for this workspace. */
export function hookLineToEvent(line: string, workspacePath: string): GibsonEvent | null {
  let o: Record<string, any>;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!o || typeof o.cwd !== 'string' || !inside(o.cwd, workspacePath)) return null;
  switch (o.event) {
    case 'PermissionRequest':
      return { kind: 'state', state: 'waiting', reason: `Permission needed: ${o.tool ?? 'tool'}` };
    case 'Notification':
      if (o.type && !WAITING_NOTIFICATIONS.has(o.type)) return null;
      // An idle prompt, like Stop, only says the turn is over: Claude may still be waiting on background jobs.
      if (o.type === 'idle_prompt') return { kind: 'state', state: 'waiting', turnEnd: true };
      return { kind: 'state', state: 'waiting', reason: typeof o.message === 'string' ? o.message : undefined };
    case 'Stop':
      return { kind: 'state', state: 'waiting', turnEnd: true };
    case 'UserPromptSubmit':
      return { kind: 'state', state: 'running' };
    default:
      return null;
  }
}
