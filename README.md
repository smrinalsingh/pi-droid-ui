# pi-droid-ui

Factory Droid look and feel for Pi: the transcript (`⛬` replies, `Thinking:` blocks, `>` past prompts), tool
rows, the borderless `>` prompt, the mode line with Pi Remote's `rc` status, the Plan (todo) widget, an agents
tray, one-line subagent rows and notices, the spinner, and the `droid` colour theme. In fullscreen, the prompt
you're reading the answer to stays pinned above the transcript as you scroll. The footer's status line
ends with the MCP badge, git branch, Lint badge, and LSP badge when available and space allows. Notices from
extensions and `!command` output typed during a run stay where they happened in the transcript instead of sitting
above the prompt until the run ends.

Tested on **Pi 1.8.0**. Parts of the transcript hook into Pi internals, so on other Pi versions some parts
may look different or fall back to Pi's stock rendering. The installer warns when the version differs.

Not affiliated with or endorsed by Factory.

## Install as a Pi package

```bash
pi install git:github.com/smrinalsingh/pi-droid-ui
```

Then set `"theme": "droid"` in `~/.pi/agent/settings.json` (or pick it in `/settings`) and fully restart Pi.

This route loads the extension and theme. On load, the extension hides the pi-subagents async widget and fleet view
(sets `asyncWidget` and `fleetView` to `false` in `~/.pi/agent/extensions/subagent/config.json` when they are not
set; an explicit `true` is kept). It does not change pi-lens or pi-claude-code-ui settings; use the installer below
if you want those adjusted too. Use one route, not both, or the extension loads twice.

## Install with the installer

1. Clone or download this repository and open a terminal in its folder.
2. Optional preview: `node install.mjs --dry-run`
3. `node install.mjs`
4. Quit Pi completely and start it again (`/reload` is not enough).

The installer:

- copies `extensions/droid-ui` to `~/.pi/agent/extensions/droid-ui` and `themes/droid.json` to `~/.pi/agent/themes/`
- sets `"theme": "droid"` in `~/.pi/agent/settings.json`
- hides the pi-subagents async widget and fleet view (`~/.pi/agent/extensions/subagent/config.json`)
- hides the pi-lens panel under the editor and turns on its status for the Lint badge (`~/.pi-lens/config.json`)
- if pi-claude-code-ui is installed, keeps it but turns off its extensions (it restyles the same transcript)

It honours `PI_CODING_AGENT_DIR` and `PI_LENS_CONFIG_PATH` and only adds or changes those keys; other settings stay
as they are. Before writing, it backs up every file it touches to `~/.pi/agent/backups/pi-droid-ui-<timestamp>/`.

Agent rows and the tray need `npm:pi-subagents`, the LSP/Lint badges need `npm:pi-lens`, and the MCP badge needs
`npm:pi-mcp-adapter`. Without them, those parts simply don't appear. The installer tells you which ones are missing.

## Use

- `/sticky-prompt` toggles the pinned prompt in fullscreen for the current run. It never shows in regular mode.
  After updating droid-ui, restart Pi to load sticky-prompt changes; `/reload` is not enough.
- `/statusline` switches between the Droid footer and Pi's default footer. In the default footer, Pi shows the `rc` status itself.
- `↓` on an empty prompt while agents run opens the pi-subagents fleet inspector.
- Pi's paste-image shortcut goes to an image-paste extension if it claims the key; otherwise Pi handles it as usual.
  Backspace immediately after an `[Image N]` marker or Delete immediately before it removes the whole marker in one undoable edit.

## Undo

The installer prints the exact command, for example:

```
node "~/.pi/agent/backups/pi-droid-ui-<timestamp>/install.mjs" --restore "~/.pi/agent/backups/pi-droid-ui-<timestamp>"
```

It puts every touched file back as it was and deletes the ones the install created. Then restart Pi.
