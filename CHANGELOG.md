# Changelog

## [0.1.7] - 2026-12-11

- In fullscreen, keep the prompt you're reading the answer to at the top of the transcript. The bar follows
  the scroll and shows the first line, any image count, and the prompt's age without moving the chat.
  Use `/sticky-prompt` to switch it off. The bar leaves prompt jumps and the selected search match visible.
  It never shows in regular mode. Restart Pi after updating droid-ui; `/reload` alone won't update the pinned bar.

## [0.1.6] - 2026-12-04

- Image paste, the editor's side (the rest is pi-setup's `image-paste` extension, 0.12.0): pi's paste-image key
  (Ctrl+V; Alt+V on Windows) is offered to that extension first and falls back to pi's own behaviour when nothing
  takes it. Backspace directly after an `[Image N]` marker, or Delete directly before it, removes the whole
  marker in one undoable step. The deletion uses pi's editor internals behind a guard and a one-time self-check;
  on a pi where that check fails, deletion is one character at a time as before.
- First test suite: `npm test` (`node --test test/`).

## [0.1.5] - 2026-12-03

- Two rows fewer around the prompt. The hints row under the prompt (`/ for commands`, `Ctrl+O expand`) is gone.
  Pi Remote's `rc` status moves from its own row at the bottom to the right end of the mode line
  (`Auto · all tools available … rc ● 1`); it is drawn only when it fits whole. The health badges and the git
  branch that lived on the hints row are appended to the status line in the order MCP, branch, Lint, LSP (LSP last
  because its width varies); on a narrow terminal they drop from the right before any other segment is cut. Other
  extensions' statuses keep their row. With the Droid footer switched off (`/statusline`), Pi's own footer shows
  `rc` as before.

## [0.1.4] - 2026-12-03

- Keep mid-run notices and `!command` output where they happened. A `ctx.ui.notify` notice (info, warning or
  error) fired while a reply is being written now goes just before that reply instead of under it, so it no longer
  sits above the prompt until the next one. A `!command` or `!!command` typed during a run goes into the transcript
  just before the reply being written (or at the end when none is), instead of waiting above the prompt and moving
  to the end when the run finishes; a slow command keeps streaming where it is. Only the drawing changes: the
  session records the same entries, so after `/reload` or resume a mid-run `!command` shows after its run, where
  the session records it. Guarded patch of Pi's `InteractiveMode`; stock placement if its shape differs.

## [0.1.3] - 2026-12-03

- Keep the `send_file` row's own one-line renderer (pi-setup 0.7.0: files the agent sends to Pi Remote).

## [0.1.2] - 2026-11-30

- Show session-owned shells on the existing agents row. Down opens agents first, otherwise `/shells`. Preserve the `shell_job` transcript renderer so output stays collapsed until expanded.

## [0.1.1] - 2026-11-28

### Changed

- Installed as a Pi package, the extension now hides the pi-subagents async widget and fleet view on load: it sets
  `asyncWidget` and `fleetView` to `false` in `~/.pi/agent/extensions/subagent/config.json` when they are not set
  (an explicit `true` is kept). The droid-ui tray and `↓` (fleet inspector) replace them. Restart Pi if they still
  show after updating.

## [0.1.0]

- Initial release.
