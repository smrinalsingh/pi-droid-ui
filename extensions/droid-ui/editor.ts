/**
 * Borderless prompt editor (SPEC item 10, amended: orange `>`; plan mode: lavender `Plan >`).
 *
 * Extends Pi's CustomEditor, so history, slash-command and @file autocomplete, paste, app keybindings and
 * multi-line editing all stay Pi's own. Only the drawing changes: the top and bottom border rows become
 * blank rows (or a dim `↑/↓ N more` when the input scrolls), and every input row gets a gutter with the
 * prompt marker on the first row:
 *   auto  `  > `       typed text at the reply text column (4)
 *   plan  `  Plan > `  Droid's `Spec >`, lavender; continuation rows, cursor and mouse follow the wider gutter
 *   bash  `  > `       green, whatever the mode (input starting with `!`)
 */
import { CustomEditor, type KeybindingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";
import { fitLine, PROMPT_LAVENDER } from "./layout";
import type { PromptMode } from "./mode";

/** `  > ` : marker one column right of the reply marker, typed text at the reply text column. */
export const PROMPT_GUTTER = 4;
const PROMPT_MARKER_COLUMN = 2;
const PLAN_MARKER = "Plan >";
/** `  Plan > `: the plan-mode gutter. */
export const PLAN_PROMPT_GUTTER = PROMPT_MARKER_COLUMN + PLAN_MARKER.length + 1;

export const DROID_EDITOR_FACTORY = Symbol.for("droid-ui.prompt-editor-factory");

type GutterKind = "auto" | "plan" | "bash";

export class DroidPromptEditor extends CustomEditor {
	private readonly droidTheme: Theme;
	private readonly getMode: () => PromptMode;
	/** Gutter of the last render, so mouse coordinates match what is on screen. */
	private lastGutter = PROMPT_GUTTER;

	constructor(
		tui: TUI,
		editorTheme: EditorTheme,
		keybindings: KeybindingsManager,
		droidTheme: Theme,
		getMode: () => PromptMode = () => "auto",
	) {
		super(tui, editorTheme, keybindings);
		this.droidTheme = droidTheme;
		this.getMode = getMode;
	}

	protected override renderTopBorder(width: number, hiddenLineCount: number): string {
		return hiddenLineCount > 0 ? fitLine(this.droidTheme.fg("dim", `↑ ${hiddenLineCount} more`), width) : "";
	}

	protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
		return hiddenLineCount > 0 ? fitLine(this.droidTheme.fg("dim", `↓ ${hiddenLineCount} more`), width) : "";
	}

	private gutterKind(): GutterKind {
		if (this.getText().trimStart().startsWith("!")) return "bash";
		try {
			return this.getMode() === "plan" ? "plan" : "auto";
		} catch {
			return "auto";
		}
	}

	override render(width: number): string[] {
		const kind = this.gutterKind();
		const gutter = kind === "plan" ? PLAN_PROMPT_GUTTER : PROMPT_GUTTER;
		if (width < gutter + 8) {
			this.lastGutter = 0;
			return super.render(width).map((line) => fitLine(line, width));
		}
		this.lastGutter = gutter;
		const lines = super.render(width - gutter);
		// SAFETY: Editor keeps these as plain instance fields (private in its typings); both are read only,
		// and a missing field falls back below, so a Pi version without them still renders correctly.
		const self = this as unknown as { renderedVisibleLineCount?: number; scrollOffset?: number };
		const visible = typeof self.renderedVisibleLineCount === "number" ? self.renderedVisibleLineCount : lines.length - 2;
		const firstRowShown = (self.scrollOffset ?? 0) === 0;
		const blank = " ".repeat(gutter);
		return lines.map((line, index) => {
			if (index === 1 && firstRowShown && visible > 0) return fitLine(this.promptGutter(kind, gutter) + line, width);
			// Border rows stay empty unless they carry a scroll hint; content and autocomplete rows are indented.
			if (line === "") return line;
			return fitLine(blank + line, width);
		});
	}

	override handleMouse(event: any): any {
		const gutter = this.lastGutter;
		if (!event || gutter === 0) return super.handleMouse(event);
		return super.handleMouse({
			...event,
			x: Math.max(0, (event.x ?? 0) - gutter),
			width: Math.max(1, (event.width ?? 1) - gutter),
		});
	}

	/** Orange `>`; lavender `Plan >` in plan mode; Pi's bash-mode colour for `!` input. */
	private promptGutter(kind: GutterKind, gutter: number): string {
		const theme = this.droidTheme;
		let marker: string;
		if (kind === "plan") marker = theme.style(PLAN_MARKER, { fg: PROMPT_LAVENDER, bold: true });
		else marker = theme.bold(theme.fg(kind === "bash" ? "bashMode" : "accent", ">"));
		const markerWidth = kind === "plan" ? PLAN_MARKER.length : 1;
		return `${" ".repeat(PROMPT_MARKER_COLUMN)}${marker}${" ".repeat(Math.max(0, gutter - PROMPT_MARKER_COLUMN - markerWidth))}`;
	}
}
