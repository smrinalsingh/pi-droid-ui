# droid-ui — Droid-style UI for Pi (design spec)

Owner decision (2026-11-17): build our own Pi extension that reproduces Factory Droid's TUI look, and
turn off `pi-claude-code-ui` (keep it installed, reversible). All three areas are in scope:
transcript, input area, plan checklist.

## Reference images (read them, sample colours with Python/PIL if available)
- Droid transcript screenshot
- Droid input/footer screenshot
- Pi today (with pi-claude-code-ui) screenshot

## The core idea: colour = role
- Orange: things the agent did. Reply marker `⛬`, tool verbs, mode line, spinner.
- Bright/default white: prose meant for the user. Inline code and file names are **bold white**, not coloured.
- Light grey: machine output (tool results). Grey italic: thinking.
- Red: errors. Blue/green/etc.: syntax colours inside commands only.
- No background bands or boxes on tool rows. Blank line between blocks. Fixed columns.

Approximate colours (sample the screenshot for exact values): orange ≈ #E8833A, tool-output grey ≈ #A8A8A8,
thinking grey ≈ #8A8A8A (italic), error red ≈ #F14C4C, prompt lavender ≈ #9C9CFF, bar green as in statusline.

## Layout columns (from the Droid screenshot)
- Col 0: `⛬` reply marker, `Plan` header, plan bar `│`, footer.
- Col 3: reply text (`⛬` + 2 spaces), tool headers, `Thinking:` blocks, `↳` result marker.
- Col 5: tool output text (after `↳ `), continuation lines of output.
Pi components may add their own 1-col padding; reproduce the relative alignment.

## Phase 1 — transcript
1. Assistant replies: orange `⛬` on the first non-empty line of every assistant text message, text with a
   hanging indent (all wrapped lines and later paragraphs start at the text column). Code-block chrome
   and tables follow the same indent.
2. Markdown in replies: inline code → bold default fg, no colour; bold → bold; headings → bold white
   (optionally underlined), NOT orange/gold; list bullets → plain `•`/`-` in grey; links → blue/underline;
   fenced code → syntax-highlighted, no heavy chrome. Achieve via a custom theme where possible.
3. Tool call header: `<Verb>` in bold orange, a space, then the main argument.
   Verb map: bash/powershell → `Execute`; read → `Read`; edit → `Edit`; write → `Create`; grep → `Grep`;
   find → `Glob`; ls → `LS`; web_search → `WebSearch`; fetch_content → `FetchUrl`;
   MCP proxy tools (`mcp`, `mcp__<server>`) → `MCP` + `<server>/<tool>` when derivable;
   anything else → PascalCase tool name.
   - Execute: the full command on one line, syntax highlighted (Pi exports `highlightCode`;
     bash → bash, powershell → powershell), truncated with `…` at width.
   - Read: path (+ line range). Edit/Create: path. Glob/LS: pattern/path.
   - Grep: header `Grep 1 search`, then `↳ "<pattern>" in <path>` in grey (as in the Droid image).
   - Generic tools: short `key: value` summary in grey.
4. Tool results: `↳ ` at col 3, output in light grey at col 5. Collapsed: at most 4 lines, then
   `... N more, Ctrl+O to view` in grey (only when truncated). Expanded (Ctrl+O): full output.
   Read collapsed: `↳ Read N lines` style summary; expanded shows content.
   Edit/Create: keep a real diff (reuse Pi's built-in result renderer via `next()` when possible),
   aligned, no background.
   Errors: same layout, error message and any partial output in red.
   Running: header plus a dim `↳ Running…` line is acceptable.
   Do not repeat `(ctrl+o to toggle)` on every row.
5. Thinking: visible (set `hideThinkingBlock: false`). Show `Thinking:` (grey italic) on its own line,
   then the full reasoning in grey italic at the text column. No collapse to "Thought for Xs".
6. Past user prompts: clearly distinct from replies. A `>` marker in prompt lavender plus default-fg
   text. A subtle background band is acceptable if that is the simplest robust route.
7. System notices: compaction summaries render as one grey line `• Session context compacted.`
   (expandable with Ctrl+O). Leave other custom messages alone unless trivially consistent.
8. Working indicator: orange spinner frames (`ctx.ui.setWorkingIndicator`). Optional polish.

## Phase 2 — input area and footer
9. Mode line widget just above the editor: `Auto · all tools available` in orange or the read-only
   plan-mode text in lavender. With the Droid footer active, Pi Remote's styled `rc` status appears at
   the right, one column from the edge, only if it fits whole with at least two columns after the mode text.
   Status changes redraw the line.
10. Editor: no border box. A prompt prefix `> ` (lavender) before the input, continuation lines aligned.
    Keep every editor feature: history, slash-command and file autocomplete, paste, keybindings,
    multi-line. The thinking level lives in the status line next to the model.
11. Footer (one `setFooter`): optional tray, Droid status line, then a row for any remaining extension
    statuses (from `footerData.getExtensionStatuses()`). The status line appends available items in this
    order, separated by grey ` | `: MCP badge, grey `⎇ branch`, Lint badge, LSP badge. Drop these items
    whole from the right before cutting existing segments; if session stats are unavailable, show the
    items alone. Don't repeat badges, `plan-mode`, `rc`, or `shells` on the remaining statuses row.
    `/statusline` switches to Pi's default footer and hides `rc` from the mode line to avoid duplication.
    The tray is **one row**: `2 agents working · 1 shell  ↓ to view`, or either count alone. Down on an
    empty, focused prompt opens the agents view first if agents run, otherwise `/shells` if shells run.

## Phase 3 — plan checklist
12. A todo tool (name `todo_write`, label `Plan`), modelled on Pi's `examples/extensions/todo.ts`.
    The model replaces the whole list each call: items `{ content, status: pending|in_progress|completed }`.
    Persist via tool result `details` so the list is rebuilt from the session branch on
    `session_start` (resume, reload, fork). Add short prompt guidance: use it for tasks with 3+ steps,
    keep exactly one item `in_progress`, mark items completed as soon as they are done.
    Transcript row: `Plan updated` header (orange verb style) with a one-line grey summary.
13. Plan widget above the editor (above the mode line, with a blank line between):
    `Plan · <done>/<total>`, then one row per item behind a grey `│` bar:
    completed → `✓` + dim strikethrough; in_progress → highlighted (bold white or orange marker);
    pending → grey `○`. Hidden when the list is empty. Long items truncate to width.

## Sticky prompt in fullscreen

- Pin the last user prompt whose **last rendered row** is on or above the first transcript row: the bar covers
  that row, so it does not count as visible. If the prompt still has rows below the bar, show the previous
  prompt instead. Show nothing above the first prompt. A user entry without any rendered rows (for example a
  textless attachment entry Pi omits) does not replace the previous prompt.
- The first non-empty line appears on one themed row with the `>` marker, an ellipsis when cut, `[N images]`
  (or `[1 image]`) when applicable, and a short age at the right when known (`2m`, `1h`, `3d`). Ages switch to
  days at 48 hours. Use terminal-cell widths, keep the background across the row, and leave Pi's scrollbar cell clear when drawn.
  The age updates with the frame.
- The bar overlays the first transcript row without adding rows, modifying the scroll position, or receiving
  input. Don't draw it when the transcript is less than two rows high or when the top row is a Pi prompt-jump
  target (a prompt or reply start), contains the selected search match, or holds a native image placement.
  Text-only image fallbacks do not suppress it. Search and selection still use Pi's original transcript.
  There is no click-to-expand view.
- `/sticky-prompt` toggles the bar for this run and reports the new state, like `/statusline`. It is on by default.
  Regular mode never paints it.
- The guarded fullscreen paint hook uses the ScrollView's current offset and Pi's cached component rows, including
  expanded tools and reordered notices. The prompt index is rebuilt only if the rendered document or width changes;
  scrolling otherwise just looks up the offset. The positions are dropped on session replacement. A one-time
  check verifies that Pi's cached parts match the rendered document. On an incompatible layout the feature stops
  for the run without changing the transcript. Restart Pi after updating the package to load a new paint hook.

Run `node test/sticky-prompt-terminal.mjs [capture-directory]` for the offline tmux check against Pi 1.8.0.

## Engineering rules
- Prefer public extension APIs: `pi.registerToolRenderer`, `pi.registerMarkdownTransformer`,
  `ctx.ui.setEditorComponent`, `setWidget`, `setFooter`, `setWorkingIndicator`, custom theme JSON,
  `pi.getSettings()`. Patch Pi prototypes (for example `AssistantMessageComponent`) only where no public
  hook exists. Every patch is feature-detected, idempotent, wrapped in try/catch, and falls back to stock
  rendering. A render error must never crash the TUI.
- No rendered line may exceed the given width (use `truncateToWidth`/`visibleWidth`).
- Must keep working: pi-subagents rows (keep their own renderers if replacing them is risky),
  MCP tools, pi-lens, Ctrl+O expand, regular `tuiMode`, narrow terminals, `/reload`, resume.
- The extension loads in every Pi process, including headless subagent children (`hasUI` false).
  It must load cleanly and do nothing UI-specific there.
- Code layout: `~/.pi/agent/extensions/droid-ui/index.ts` plus small modules in the same folder.
  Pi auto-discovers `*/index.ts`.
