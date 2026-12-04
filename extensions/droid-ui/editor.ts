/**
 * Borderless prompt editor (SPEC item 10, amended: orange `>`; plan mode: lavender `Plan >`).
 *
 * Extends Pi's CustomEditor, so history, slash-command and @file autocomplete, paste, app keybindings and
 * multi-line editing stay Pi's own, with an optional image-paste listener and atomic image-marker deletion.
 * The top and bottom border rows become blank rows (or a dim `↑/↓ N more` when the input scrolls), and
 * every input row gets a gutter with the prompt marker on the first row:
 *   auto  `  > `       typed text at the reply text column (4)
 *   plan  `  Plan > `  Droid's `Spec >`, lavender; continuation rows, cursor and mouse follow the wider gutter
 *   bash  `  > `       green, whatever the mode (input starting with `!`)
 */
import { CustomEditor, type ExtensionAPI, type KeybindingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import { type EditorTheme, getKeybindings, type TUI } from "@earendil-works/pi-tui";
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

type StockCharacterDeletion = {
	handleBackspace?: () => void;
	handleForwardDelete?: () => void;
	segment?: (text: string, mode: "word" | "grapheme") => Iterable<Intl.SegmentData>;
};

// Pi reloads extension modules without their module cache.
const MARKER_DELETION_VERIFIED = Symbol.for("droid-ui.marker-deletion-verified");
const markerDeletionProcess = process as typeof process & { [MARKER_DELETION_VERIFIED]?: boolean };

export class DroidPromptEditor extends CustomEditor {
	private readonly editorTui: TUI;
	private readonly editorTheme: EditorTheme;
	private readonly droidTheme: Theme;
	private readonly promptKeybindings: KeybindingsManager;
	private readonly events: ExtensionAPI["events"];
	private readonly getMode: () => PromptMode;
	/** Gutter of the last render, so mouse coordinates match what is on screen. */
	private lastGutter = PROMPT_GUTTER;

	constructor(
		tui: TUI,
		editorTheme: EditorTheme,
		keybindings: KeybindingsManager,
		droidTheme: Theme,
		events: ExtensionAPI["events"],
		getMode: () => PromptMode = () => "auto",
	) {
		super(tui, editorTheme, keybindings);
		this.editorTui = tui;
		this.editorTheme = editorTheme;
		this.droidTheme = droidTheme;
		this.promptKeybindings = keybindings;
		this.events = events;
		this.getMode = getMode;
	}

	override handleInput(data: string): void {
		if (this.promptKeybindings.matches(data, "app.clipboard.pasteImage")) {
			// Use CustomEditor's dispatch so extension shortcuts and autocomplete page keys still go first.
			const stockPaste = this.onPasteImage;
			const offerCapture = () => {
				this.onPasteImage = stockPaste;
				const request = { handled: false };
				this.events.emit("image-paste:capture", request);
				if (request.handled !== true) stockPaste?.call(this);
			};
			this.onPasteImage = offerCapture;
			try {
				super.handleInput(data);
			} finally {
				if (this.onPasteImage === offerCapture) this.onPasteImage = stockPaste;
			}
			return;
		}

		if (markerDeletionProcess[MARKER_DELETION_VERIFIED] === false) return super.handleInput(data);
		const keybindings = getKeybindings();
		const backward = keybindings.matches(data, "tui.editor.deleteCharBackward");
		if (!backward && !keybindings.matches(data, "tui.editor.deleteCharForward")) return super.handleInput(data);

		this.handleCharacterDeletion(data, backward, () => {
			if (markerDeletionProcess[MARKER_DELETION_VERIFIED] === undefined) {
				markerDeletionProcess[MARKER_DELETION_VERIFIED] = false;
				markerDeletionProcess[MARKER_DELETION_VERIFIED] = this.checkMarkerDeletion();
			}
			return markerDeletionProcess[MARKER_DELETION_VERIFIED];
		});
	}

	private handleCharacterDeletion(data: string, backward: boolean, verifyMarkerDeletion: () => boolean): void {
		const cursor = this.getCursor?.();
		if (!cursor) return super.handleInput(data);
		const { line, col } = cursor;
		const text = this.getLines?.()[line];
		if (typeof text !== "string" || !Number.isInteger(col) || col < 0 || col > text.length) {
			return super.handleInput(data);
		}
		const edge = backward ? text.slice(0, col) : text.slice(col);
		const marker = (backward ? /\[Image [1-9]\d*\]$/ : /^\[Image [1-9]\d*\]/).exec(edge);
		if (!marker) return super.handleInput(data);

		// Pi 1.8.0's private char-delete methods use the edge grapheme from segment(text, mode).
		// Shadow only on this instance for this key, letting Pi own undo, cursor and its paste registry.
		const self = this as unknown as StockCharacterDeletion;
		const action = backward ? "handleBackspace" : "handleForwardDelete";
		const deleteChar = self[action];
		const segment = self.segment;
		if (
			typeof deleteChar !== "function" || deleteChar.length !== 0 ||
			typeof segment !== "function" || segment.length !== 2 ||
			Object.hasOwn(self, action) || Object.hasOwn(self, "segment") || !Object.isExtensible(self)
		) {
			return super.handleInput(data);
		}

		const deleteMarker = () => {
			delete self[action];
			// Probe only after Pi dispatches to char-delete, not on a consumed shortcut.
			if (!verifyMarkerDeletion()) return deleteChar.call(this);
			const segmentMarker: NonNullable<StockCharacterDeletion["segment"]> = (input, mode) => {
				if (input === edge && mode === "grapheme") {
					delete self.segment;
					return [{ segment: marker[0], index: marker.index, input }];
				}
				return segment.call(this, input, mode);
			};
			Object.defineProperty(self, "segment", { configurable: true, value: segmentMarker });
			try {
				deleteChar.call(this);
			} finally {
				if (self.segment === segmentMarker) delete self.segment;
			}
		};
		Object.defineProperty(self, action, { configurable: true, value: deleteMarker });
		try {
			super.handleInput(data);
		} finally {
			if (self[action] === deleteMarker) delete self[action];
		}
	}

	private checkMarkerDeletion(): boolean {
		try {
			// Pi's constructors initialize editor-local state; registration happens outside them.
			const EditorClass = this.constructor as typeof DroidPromptEditor;
			const scratch = new EditorClass(this.editorTui, this.editorTheme, this.promptKeybindings, this.droidTheme, this.events, this.getMode);
			const input = (data: string) => CustomEditor.prototype.handleInput.call(scratch, data);
			const backspace = () => scratch.handleCharacterDeletion("\x7f", true, () => true);
			const draft = "a [Image 1] b";
			scratch.setText(draft);
			input("\x1b[D");
			input("\x1b[D");
			backspace();
			if (scratch.getText() !== "a  b") return false;
			// Default undo keys on Unix, Windows, and WSL, without changing global bindings.
			const undo = ["\x1f", "\x1a", "\x1b[122;3u"].find((key) => getKeybindings().matches(key, "tui.editor.undo"));
			if (undo === undefined) return false;
			input(undo);
			if (scratch.getText() !== draft) return false;

			scratch.setText("");
			const pasted = "pasted\n".repeat(11);
			input(`\x1b[200~${pasted}\x1b[201~`);
			const pasteMarker = scratch.getText();
			if (!/^\[paste #\d+ \+\d+ lines\]$/.test(pasteMarker)) return true;
			scratch.insertTextAtCursor("[Image 1]");
			backspace();
			return scratch.getText() === pasteMarker && scratch.getExpandedText() === pasted;
		} catch {
			return false;
		}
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
