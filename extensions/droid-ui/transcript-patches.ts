/**
 * Prototype patches for transcript parts that have no public rendering hook:
 *
 * - AssistantMessageComponent: orange `⛬` on the first line of each reply with a hanging indent, a grey
 *   italic `Thinking:` label over visible thinking, everything at the text column, and bold inline code.
 * - UserMessageComponent: past prompts as one band row (no padding rows) with a coloured bar in the marker
 *   column, Droid-style: orange for prompts sent in normal mode, lavender for prompts sent in plan mode. Text
 *   at the reply text column.
 * - CompactionSummaryMessageComponent: one grey `• Session context compacted.` line while collapsed.
 *
 * Each patch is feature-detected and idempotent: the stock method is stored once per prototype under a
 * global symbol, so `/reload` re-wraps the stock method instead of stacking wrappers. Every wrapper falls
 * back to the stock output if decoration throws.
 */
import {
	AssistantMessageComponent,
	CompactionSummaryMessageComponent,
	type Theme,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { type Component, Markdown, MouseRegion, Spacer, stripTerminalSequences, Text } from "@earendil-works/pi-tui";
import {
	fitLine,
	gutterPad,
	markerGutter,
	NOTICE_BULLET,
	PROMPT_BAR_ORANGE,
	PROMPT_LAVENDER,
	REPLY_MARKER,
	TEXT_INDENT,
} from "./layout";
import type { PromptMode } from "./mode";

const STOCK_METHODS = Symbol.for("droid-ui.stock-methods");
const BOLD_CODE_THEME = Symbol.for("droid-ui.bold-inline-code");

const OSC133_ZONE_START = "\x1b]133;A\x07";
const OSC133_ZONE_END = "\x1b]133;B\x07";
const OSC133_ZONE_FINAL = "\x1b]133;C\x07";

/** Narrower than this, components render stock: the gutter would leave too little room for text. */
const MIN_DECORATED_WIDTH = TEXT_INDENT + 8;

let transcriptTheme: Theme | undefined;

/** The theme proxy from `ctx.ui.theme`; it always resolves to the active theme. */
export function setTranscriptTheme(theme: Theme | undefined): void {
	transcriptTheme = theme;
}

/** Where a past prompt's mode comes from: its session entry, or the current mode for a just-sent prompt. */
export interface PromptModeSource {
	/** Mode recorded for a persisted prompt (session-entry id), or undefined when unknown. */
	forEntry(entryId: string): PromptMode | undefined;
	/** Mode in force right now. */
	current(): PromptMode;
}

let promptModeSource: PromptModeSource | undefined;

export function setPromptModeSource(source: PromptModeSource | undefined): void {
	promptModeSource = source;
}

const PROMPT_MODE = Symbol.for("droid-ui.prompt-mode");

/**
 * The mode a prompt was sent in. Prompts rebuilt from the session (reload, resume) carry their entry id and are
 * looked up; a prompt sent in this session has no id yet, so it takes the mode in force at its first render,
 * which is right after it was sent. The answer is kept on the component, so later toggles never recolour it.
 */
function promptModeOf(component: any): PromptMode {
	const kept = component?.[PROMPT_MODE];
	if (kept === "auto" || kept === "plan") return kept;
	const entryId = typeof component?.messageId === "string" ? component.messageId : undefined;
	let mode: PromptMode | undefined;
	try {
		if (entryId) mode = promptModeSource?.forEntry(entryId);
		if (!mode && !entryId) mode = promptModeSource?.current();
	} catch {
		mode = undefined;
	}
	if (!mode) return "auto";
	try {
		Object.defineProperty(component, PROMPT_MODE, { value: mode, configurable: true, writable: true, enumerable: false });
	} catch {
		// Frozen component: resolve again next frame.
	}
	return mode;
}

type AnyFunction = (this: any, ...args: any[]) => any;

function installPatch(proto: any, method: string, wrap: (stock: AnyFunction) => AnyFunction): boolean {
	if (!proto || typeof proto !== "object") return false;
	if (!Object.prototype.hasOwnProperty.call(proto, STOCK_METHODS)) {
		Object.defineProperty(proto, STOCK_METHODS, { value: {}, enumerable: false, configurable: true });
	}
	const stockMethods = proto[STOCK_METHODS] as Record<string, AnyFunction>;
	const stock = stockMethods[method] ?? proto[method];
	if (typeof stock !== "function") return false;
	stockMethods[method] = stock;
	proto[method] = wrap(stock);
	return true;
}

function isMarkdownComponent(value: unknown): value is Markdown {
	if (value instanceof Markdown) return true;
	const candidate = value as { render?: unknown; setText?: unknown } | null;
	return (
		!!candidate &&
		typeof candidate.render === "function" &&
		typeof candidate.setText === "function" &&
		"defaultTextStyle" in candidate &&
		"options" in candidate
	);
}

/** A MouseRegion seen structurally: its `child` field is private in pi-tui's typings but a plain field at runtime. */
type MouseRegionLike = Component & { child: unknown };

function isMouseRegion(value: unknown): value is MouseRegionLike {
	const candidate = value as { child?: unknown; onMouse?: unknown; render?: unknown } | null;
	if (!candidate || typeof candidate.render !== "function") return false;
	return value instanceof MouseRegion || ("child" in candidate && typeof candidate.onMouse === "function");
}

function hasVisibleText(line: string): boolean {
	return stripTerminalSequences(line).trim().length > 0;
}

type IndentKind = "reply" | "thinking" | "plain";

/**
 * Renders a transcript block TEXT_INDENT columns in. `reply` puts the orange `⛬` in the gutter of the
 * first non-empty line; `thinking` adds a `Thinking:` label line above the block.
 */
class HangingIndent implements Component {
	private cacheWidth: number | undefined;
	private cacheInner: string[] | undefined;
	private cacheLines: string[] | undefined;

	constructor(
		readonly inner: Component,
		private readonly pad: number,
		private readonly kind: IndentKind,
	) {}

	render(width: number): string[] {
		if (width < MIN_DECORATED_WIDTH) return this.inner.render(width);
		try {
			return this.renderDecorated(width);
		} catch {
			// Decoration failed: show the stock block rather than nothing.
			return this.inner.render(width);
		}
	}

	private renderDecorated(width: number): string[] {
		const innerLines = this.inner.render(width - TEXT_INDENT);
		if (this.cacheLines && this.cacheWidth === width && this.cacheInner === innerLines) return this.cacheLines;
		const theme = transcriptTheme;
		const out: string[] = [];
		if (this.kind === "thinking" && innerLines.some(hasVisibleText)) {
			const label = theme ? theme.italic(theme.fg("thinkingText", "Thinking:")) : "Thinking:";
			out.push(" ".repeat(this.pad + TEXT_INDENT) + label);
		}
		let markerPlaced = this.kind !== "reply";
		for (const line of innerLines) {
			if (!markerPlaced && hasVisibleText(line)) {
				const glyph = theme ? theme.fg("accent", REPLY_MARKER) : REPLY_MARKER;
				out.push(markerGutter(this.pad, glyph) + line);
				markerPlaced = true;
				continue;
			}
			out.push(" ".repeat(TEXT_INDENT) + line);
		}
		const lines = out.map((line) => fitLine(line, width));
		this.cacheWidth = width;
		this.cacheInner = innerLines;
		this.cacheLines = lines;
		return lines;
	}

	invalidate(): void {
		this.cacheWidth = undefined;
		this.cacheInner = undefined;
		this.cacheLines = undefined;
		this.inner.invalidate?.();
	}

	handleMouse(event: any): any {
		const inner = this.inner as { handleMouse?: (event: any) => any };
		if (typeof inner.handleMouse !== "function" || !event) return undefined;
		const top = this.cacheLines && this.cacheInner && this.cacheLines.length > this.cacheInner.length ? 1 : 0;
		return inner.handleMouse({
			...event,
			x: Math.max(0, (event.x ?? 0) - TEXT_INDENT),
			y: Math.max(0, (event.y ?? 0) - top),
			width: Math.max(1, (event.width ?? 1) - TEXT_INDENT),
			height: Math.max(1, (event.height ?? 1) - top),
		});
	}
}

/** Inline code renders bold in the default foreground; the theme cannot express bold, so wrap `code`. */
function useBoldInlineCode(component: any): void {
	const markdownTheme = component?.markdownTheme;
	if (!markdownTheme || markdownTheme[BOLD_CODE_THEME]) return;
	if (typeof markdownTheme.code !== "function" || typeof markdownTheme.bold !== "function") return;
	component.markdownTheme = {
		...markdownTheme,
		code: (text: string) => markdownTheme.bold(markdownTheme.code(text)),
		[BOLD_CODE_THEME]: true,
	};
}

/** Wrap the children AssistantMessageComponent.updateContent just built. */
function decorateAssistantMessage(component: any): void {
	const container = component?.contentContainer;
	const children: unknown[] | undefined = container?.children;
	if (!Array.isArray(children)) return;
	const pad = gutterPad(component.outputPad);
	let replyMarked = false;
	const decorated = children.map((child) => {
		if (!child || child instanceof Spacer || child instanceof HangingIndent) return child;
		if (isMouseRegion(child)) {
			// Thinking run: Markdown when visible, the hidden-thinking label (Text) when collapsed.
			return new HangingIndent(child, pad, isMarkdownComponent(child.child) ? "thinking" : "plain");
		}
		if (isMarkdownComponent(child)) {
			const kind: IndentKind = replyMarked ? "plain" : "reply";
			replyMarked = true;
			return new HangingIndent(child, pad, kind);
		}
		if (child instanceof Text) return new HangingIndent(child, pad, "plain");
		return child;
	});
	container.children = decorated;
}

function patchAssistantMessages(): boolean {
	return installPatch(AssistantMessageComponent?.prototype, "updateContent", (stock) =>
		function droidUpdateContent(this: any, ...args: any[]) {
			try {
				useBoldInlineCode(this);
			} catch {
				// Keep the stock Markdown theme.
			}
			const result = stock.apply(this, args);
			try {
				decorateAssistantMessage(this);
			} catch {
				// Keep the stock children.
			}
			return result;
		},
	);
}

function renderUserPrompt(component: any, width: number): string[] | undefined {
	const theme = transcriptTheme;
	const children = component?.children;
	if (!theme || !Array.isArray(children) || children.length !== 1 || width < MIN_DECORATED_WIDTH) return undefined;
	const markdown = children[0];
	if (!isMarkdownComponent(markdown)) return undefined;
	const pad = gutterPad(component.outputPad);
	const rendered = markdown.render(width - TEXT_INDENT);
	// Droid draws a prompt as tight band rows: drop the Markdown's blank padding rows above and below the text.
	let start = 0;
	let end = rendered.length;
	while (start < end && !hasVisibleText(rendered[start]!)) start++;
	while (end > start && !hasVisibleText(rendered[end - 1]!)) end--;
	const body = rendered.slice(start, end);
	if (body.length === 0) return undefined;
	const band = (text: string) => theme.bg("userMessageBg", text);
	const barColor = promptModeOf(component) === "plan" ? PROMPT_LAVENDER : PROMPT_BAR_ORANGE;
	// Margin column(s) unbanded, a one-cell bar in the marker column, then the band up to the text column.
	const gutter =
		" ".repeat(pad) + theme.style(" ", { bg: barColor }) + band(" ".repeat(Math.max(0, TEXT_INDENT - pad - 1)));
	const lines = body.map((line) => fitLine(gutter + line, width));
	lines[0] = OSC133_ZONE_START + lines[0];
	lines[lines.length - 1] = OSC133_ZONE_END + OSC133_ZONE_FINAL + lines[lines.length - 1];
	return lines;
}

function patchUserMessages(): boolean {
	return installPatch(UserMessageComponent?.prototype, "render", (stock) =>
		function droidUserMessageRender(this: any, width: number) {
			try {
				const lines = renderUserPrompt(this, width);
				if (lines) return lines;
			} catch {
				// Fall through to the stock prompt.
			}
			// Stock output, clamped: at 1-2 columns the stock prompt is 3 columns wide, and Pi stops on over-wide lines.
			const stockLines = stock.call(this, width);
			return Array.isArray(stockLines) ? stockLines.map((line: string) => fitLine(line, width)) : stockLines;
		},
	);
}

function compactionNotice(component: any, width: number): string[] {
	const theme = transcriptTheme;
	const pad = gutterPad(component?.paddingX);
	const grey = (text: string) => (theme ? theme.fg("toolOutput", text) : text);
	// Text at the reply text column: the gutter, then the same outputPad the reply Markdown adds itself.
	return [fitLine(markerGutter(pad, grey(NOTICE_BULLET)) + " ".repeat(pad) + grey("Session context compacted."), width)];
}

function patchCompactionSummaries(): boolean {
	const proto = CompactionSummaryMessageComponent?.prototype;
	const rendered = installPatch(proto, "render", (stock) =>
		function droidCompactionRender(this: any, width: number) {
			if (!this.expanded) {
				try {
					return compactionNotice(this, width);
				} catch {
					// Fall through to the stock box.
				}
			}
			return stock.call(this, width);
		},
	);
	// The collapsed notice is one line, so the stock click target (inside the box padding) moved.
	installPatch(proto, "handleMouse", (stock) =>
		function droidCompactionMouse(this: any, event: any) {
			if (!this.expanded && event?.type === "click" && event.button === "left" && typeof this.setExpanded === "function") {
				this.setExpanded(true);
				return { handled: true };
			}
			return stock.call(this, event);
		},
	);
	return rendered;
}

export interface TranscriptPatchReport {
	assistant: boolean;
	user: boolean;
	compaction: boolean;
}

/** Install all transcript patches. Safe to call repeatedly. */
export function installTranscriptPatches(): TranscriptPatchReport {
	const attempt = (patch: () => boolean) => {
		try {
			return patch();
		} catch {
			return false;
		}
	};
	return {
		assistant: attempt(patchAssistantMessages),
		user: attempt(patchUserMessages),
		compaction: attempt(patchCompactionSummaries),
	};
}
