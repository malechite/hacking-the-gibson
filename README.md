# Hacking The Gibson

A VS Code extension. While Claude Code works in the integrated terminal, an editor tab above it flies through a 90s-CGI city of translucent RAM towers, and Claude's output is typed onto the towers as you pass. When Claude is waiting for you, the flight eases to a stop in front of a tower with a blinking cursor; it takes off again when you answer.

## Run it

```sh
npm install
npm run build
```

Open this folder in VS Code and press **F5** (Run Extension). In the window that opens:

- **Hacking The Gibson: Replay Demo** plays a canned session, no Claude needed.
- Or open a folder, run `claude` in the integrated terminal and send a prompt. The tab opens on its own.

To see the scene in a browser instead, build and open `webview/preview.html`. It loops the demo; `?warp=20` starts 20 seconds in and `?bloom=0` turns off post-processing.

## What shows up on the towers

| Colour | What |
| --- | --- |
| White | Claude's messages |
| Amber | Tool calls (`$ npm test`, `Edit src/x.ts`) |
| Green | First lines of tool output |
| Magenta | Your prompts, and the input cursor |

## How it works

VS Code gives extensions no stable way to read what a terminal displays, so the extension follows the session transcript Claude Code already writes to `~/.claude/projects/<workspace>/<session>.jsonl`. It only reads text appended after it starts, and only for the first folder of the open workspace. Nothing leaves your machine.

The flight pauses when:

- Claude finishes its turn and has nothing running in the background,
- Claude asks a question or presents a plan,
- (with hooks installed) Claude Code asks for permission to run a tool.

### Background jobs

When Claude ends its turn with background agents or background shell commands still running, the prompt is open but Claude will carry on by itself when they report back. The flight keeps going, a little slower, and the status line reads `BACKGROUND JOBS: 2`. It pauses once the last job has finished and Claude has had its say. A question or a permission prompt still pauses it at once.

A background shell command only counts for its first 10 minutes, so a dev server left running does not keep the flight going for the rest of the session.

### Permission prompts

A permission prompt is not written to the transcript, so by default the flight keeps going while one is open. **Hacking The Gibson: Install Claude Code Hooks** adds four hooks (`Notification`, `Stop`, `UserPromptSubmit`, `PermissionRequest`) to this workspace's `.claude/settings.local.json`, after asking. Each runs `~/.hacking-the-gibson/hook.js`, which appends the event name and working folder to `~/.hacking-the-gibson/events.jsonl` and nothing else. **Remove Claude Code Hooks** takes them out again and leaves any other hooks alone.

After you approve a permission prompt, the flight resumes when the tool's result arrives, not at the moment you approve, because Claude Code sends no event for the approval itself.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `hackingTheGibson.autoOpen` | `true` | Open the tab when Claude Code becomes active. Closing the tab keeps it closed until you run **Open**. |
| `hackingTheGibson.showToolOutput` | `true` | Show tool results, not only messages and tool calls. |
| `hackingTheGibson.speed` | `1` | Flight speed multiplier. |
| `hackingTheGibson.bloom` | `true` | Glow and scanlines. Turn off on a slow GPU. |

## Development

```sh
npm run watch      # rebuild on change
npm run typecheck
npm test
```

- `src/` is the extension host: transcript parsing (`transcript.ts`), file following (`tail.ts`), hooks (`hooks.ts`), the tab (`panel.ts`).
- `webview/` is the scene (Three.js): `city.ts` towers, floor and electrons; `flight.ts` the route; `towerText.ts` the text panels; `main.ts` the loop.

Soundtrack not included.
