#!/usr/bin/env node
// Invoked by Claude Code hooks (installed by "Hacking The Gibson: Install Claude Code Hooks").
// Records that an event happened so the extension can pause or resume the flight.
// It writes no prompt text or tool input, prints nothing, and always exits 0.
const fs = require('fs');
const os = require('os');
const path = require('path');

let data = '';
process.stdin.on('data', (c) => (data += c));
process.stdin.on('end', () => {
  try {
    const o = JSON.parse(data);
    const dir = path.join(os.homedir(), '.hacking-the-gibson');
    fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      event: o.hook_event_name,
      cwd: o.cwd,
      type: o.notification_type,
      message: o.hook_event_name === 'Notification' ? o.message : undefined,
      tool: o.tool_name,
      t: Date.now(),
    });
    fs.appendFileSync(path.join(dir, 'events.jsonl'), line + '\n');
  } catch {
    // never get in Claude's way
  }
});
