import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { DEMO } from './demo.ts';
import type { GibsonEvent, GibsonState } from './events.ts';
import { HOOK_DIR, HOOK_EVENTS, HOOK_SCRIPT, hookLineToEvent, mergeHooks, stripHooks } from './hooks.ts';
import { GibsonPanel } from './panel.ts';
import { DirFollower } from './tail.ts';
import { projectDirFor, TranscriptParser } from './transcript.ts';

/** How long assistant prose with no recorded stop reason may sit before we call the turn finished. */
const QUIET_MS = 8000;
/** How often to look again while background jobs are keeping the flight going (shell jobs stop counting after a while). */
const RECHECK_MS = 30000;

export function activate(context: vscode.ExtensionContext): void {
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const cfg = () => vscode.workspace.getConfiguration('hackingTheGibson');

  let panel: GibsonPanel | undefined;
  let dismissed = false; // user closed the tab: do not reopen it on our own
  let state: GibsonState = 'idle';
  let jobs: number | undefined;
  let demoTimers: ReturnType<typeof setTimeout>[] = [];
  let quietTimer: ReturnType<typeof setTimeout> | undefined;

  const sendConfig = () =>
    panel?.post({ type: 'config', speed: cfg().get('speed', 1), bloom: cfg().get('bloom', true) });

  const openPanel = () => {
    if (panel) return panel;
    panel = new GibsonPanel(
      context.extensionUri,
      () => {
        sendConfig();
        panel?.post({ type: 'event', event: { kind: 'state', state, jobs } });
      },
      () => {
        panel = undefined;
        dismissed = true;
        stopDemo();
      },
    );
    return panel;
  };

  const emit = (ev: GibsonEvent) => {
    if (ev.kind === 'state') {
      if (ev.state === state && ev.jobs === jobs) return;
      state = ev.state;
      jobs = ev.jobs;
    } else if (ev.kind === 'result' && !cfg().get('showToolOutput', true)) {
      return;
    }
    panel?.post({ type: 'event', event: ev });
  };

  const stopDemo = () => {
    demoTimers.forEach(clearTimeout);
    demoTimers = [];
  };

  if (workspace) {
    const parser = new TranscriptParser();
    const transcripts = new DirFollower(projectDirFor(workspace), (text, switched) => {
      if (switched) parser.reset();
      const events = parser.feed(text);
      clearTimeout(quietTimer);
      if (parser.maybeDone) quietTimer = setTimeout(() => emit(parser.rest()), QUIET_MS);
      if (!events.length) return;
      if (!panel && !dismissed && cfg().get('autoOpen', true)) openPanel();
      stopDemo();
      events.forEach(emit);
    });
    transcripts.start();
    const recheck = setInterval(() => {
      if (state === 'background') emit(parser.rest());
    }, RECHECK_MS);

    let hookBuf = '';
    const hookEvents = new DirFollower(HOOK_DIR, (text) => {
      hookBuf += text;
      const lines = hookBuf.split('\n');
      hookBuf = lines.pop() ?? '';
      for (const line of lines) {
        const ev = line.trim() && hookLineToEvent(line, workspace);
        if (!ev) continue;
        emit(ev.kind === 'state' && ev.turnEnd ? parser.rest() : ev);
      }
    });
    hookEvents.start();

    context.subscriptions.push({
      dispose: () => {
        transcripts.stop();
        hookEvents.stop();
        clearTimeout(quietTimer);
        clearInterval(recheck);
      },
    });
  }

  // Keep the hook event log from growing without bound.
  try {
    const log = path.join(HOOK_DIR, 'events.jsonl');
    if (fs.statSync(log).size > 1024 * 1024) fs.truncateSync(log);
  } catch {
    // no log yet
  }

  const settingsFile = () => (workspace ? path.join(workspace, '.claude', 'settings.local.json') : undefined);

  const readSettings = (file: string): Record<string, unknown> | undefined => {
    if (!fs.existsSync(file)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // fall through
    }
    vscode.window.showErrorMessage(`Hacking The Gibson: ${file} is not valid JSON, so it was left unchanged.`);
    return undefined;
  };

  const writeSettings = (file: string, settings: Record<string, unknown>) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('hackingTheGibson.open', () => {
      dismissed = false;
      openPanel().reveal();
    }),

    vscode.commands.registerCommand('hackingTheGibson.demo', () => {
      dismissed = false;
      const p = openPanel();
      p.reveal();
      stopDemo();
      p.post({ type: 'reset' });
      state = 'idle';
      jobs = undefined;
      demoTimers = DEMO.map((d) => setTimeout(() => emit(d.event), d.at * 1000));
    }),

    vscode.commands.registerCommand('hackingTheGibson.installHooks', async () => {
      const file = settingsFile();
      if (!file) {
        vscode.window.showWarningMessage('Hacking The Gibson: open a folder first.');
        return;
      }
      const ok = await vscode.window.showInformationMessage(
        `Add ${HOOK_EVENTS.join(', ')} hooks to ${path.relative(workspace!, file)}?`,
        {
          modal: true,
          detail:
            'They let the flight pause as soon as Claude Code asks for permission. Each hook runs a small script ' +
            `(${HOOK_SCRIPT}) that records the event name and working folder, nothing else. Other hooks in the file are kept.`,
        },
        'Install',
      );
      if (ok !== 'Install') return;
      const settings = readSettings(file);
      if (!settings) return;
      fs.mkdirSync(HOOK_DIR, { recursive: true });
      fs.copyFileSync(vscode.Uri.joinPath(context.extensionUri, 'media', 'hook.js').fsPath, HOOK_SCRIPT);
      writeSettings(file, mergeHooks(settings));
      vscode.window.showInformationMessage(
        'Hacking The Gibson: hooks installed. If a running Claude Code session does not pick them up, restart it.',
      );
    }),

    vscode.commands.registerCommand('hackingTheGibson.removeHooks', () => {
      const file = settingsFile();
      if (!file || !fs.existsSync(file)) return;
      const settings = readSettings(file);
      if (!settings) return;
      writeSettings(file, stripHooks(settings));
      vscode.window.showInformationMessage('Hacking The Gibson: hooks removed.');
    }),

    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('hackingTheGibson')) sendConfig();
    }),

    { dispose: () => panel?.dispose() },
  );
}

export function deactivate(): void {}
