/**
 * Shared layout for the Droid transcript: columns, glyphs, and small line helpers.
 *
 * Columns are relative to Pi's `outputPad` (the 1-column transcript margin). They were measured on the
 * Droid reference screenshot (7 px per cell): the reply marker sits in the margin column, reply text and tool
 * headers start 3 columns later, the `↳` result marker one column after that, and tool output after `↳ `.
 */
import { rgbColor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** Width of the reply-marker gutter: `⛬` plus two spaces. Reply text, tool headers and `Thinking:` start here. */
export const TEXT_INDENT = 3;
/** `↳` sits one column right of the header text (Droid screenshot), so output after `↳ ` starts 3 columns in. */
export const RESULT_ARROW_OFFSET = 1;
export const RESULT_TEXT_OFFSET = RESULT_ARROW_OFFSET + 2;
/** Tool output lines shown before `... N more, Ctrl+O to view`. */
export const COLLAPSED_OUTPUT_LINES = 4;

export const REPLY_MARKER = "⛬";
export const RESULT_ARROW = "↳";
export const PROMPT_MARKER = ">";
export const NOTICE_BULLET = "•";

/** Droid's prompt lavender (xterm 147). No theme token carries this role, so it is a concrete colour. */
export const PROMPT_LAVENDER = rgbColor(0xaf, 0xaf, 0xff);
/** Bar in front of past prompts sent in normal mode: Droid's `#D75F00`, sampled from its transcript. */
export const PROMPT_BAR_ORANGE = rgbColor(0xd7, 0x5f, 0x00);

/** Clamp Pi's outputPad setting into the gutter so the marker never pushes text past TEXT_INDENT. */
export function gutterPad(outputPad: unknown): number {
	const value = typeof outputPad === "number" && Number.isFinite(outputPad) ? Math.floor(outputPad) : 1;
	return Math.max(0, Math.min(TEXT_INDENT - 1, value));
}

/** The TEXT_INDENT-wide gutter with a styled one-column glyph at column `pad`. */
export function markerGutter(pad: number, styledGlyph: string): string {
	return " ".repeat(pad) + styledGlyph + " ".repeat(Math.max(0, TEXT_INDENT - pad - 1));
}

/** Header text column for tool rows and `Thinking:` labels (absolute, including outputPad). */
export function headerColumn(pad: number): number {
	return pad + TEXT_INDENT;
}

/** Hard guarantee that a line never exceeds the render width. */
export function fitLine(line: string, width: number): string {
	if (width <= 0) return "";
	return visibleWidth(line) > width ? truncateToWidth(line, width, "") : line;
}

/** `ctrl+o` -> `Ctrl+O`, the way Droid prints key hints. */
export function formatKeyLabel(raw: string | undefined, fallback = "Ctrl+O"): string {
	const text = (raw ?? "").trim();
	if (!text) return fallback;
	const first = text.split(/[,/]| or /)[0]?.trim() ?? text;
	return first
		.split("+")
		.map((part) => (part.length <= 1 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
		.join("+");
}
