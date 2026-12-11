import { InteractiveMode, SkillInvocationMessageComponent, type Theme, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import * as piTui from "@earendil-works/pi-tui";
import { PROMPT_LAVENDER, PROMPT_MARKER } from "./layout";

const { compositeTuiLine, stripTerminalSequences, truncateToWidth, visibleWidth } = piTui;
const OSC133_PROMPT_START = /^\x1b\]133;A(?:\x07|\x1b\\)/;

type Lines = readonly string[];
interface ContainerRender {
	width: number;
	children: readonly object[];
	parts: readonly Lines[];
	lines: Lines;
}
interface ChatContainer {
	children: object[];
	childLines?: ContainerRender;
}
interface InteractiveChat {
	documentContainer: ChatContainer;
	chatContainer: ChatContainer;
}
interface ScrollViewState {
	scrollTop: number;
	viewportHeight: number;
	isScrollbarVisible: boolean;
}
interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}
interface LayoutBox {
	component: object;
	rect: Rect;
	clip: Rect;
	children: LayoutBox[];
	scrollView?: ScrollViewState;
	scrollContentLines?: Lines;
	lines?: Lines;
}
interface LayoutFrame {
	width: number;
	height: number;
	root: LayoutBox;
	primaryScrollView?: ScrollViewState;
}
interface FrameViewport {
	mode: string;
	activeSearch?: { selectedIndex: number; matches: readonly { segments: readonly { row: number }[] }[] };
}
interface UserMessage {
	role: "user";
	content: string | readonly { type: string }[];
	timestamp?: number;
}
export interface PromptPreview {
	text: string;
	images: number;
	timestamp?: number;
}
interface RenderedPrompt extends PromptPreview {
	last: object;
}
export interface PromptPosition extends PromptPreview {
	/** Exclusive end: it equals scrollTop + 1 when the bar covers the prompt's last row. */
	end: number;
}
interface PositionCache {
	document: ContainerRender;
	chat: ContainerRender;
	positions: PromptPosition[];
}

export function promptAbove(positions: readonly PromptPosition[], scrollTop: number): PromptPosition | undefined {
	let low = 0;
	let high = positions.length;
	while (low < high) {
		const middle = Math.floor((low + high) / 2);
		if (positions[middle]!.end <= scrollTop + 1) low = middle + 1;
		else high = middle;
	}
	return positions[low - 1];
}

function firstPromptLine(text: string): string {
	for (const line of stripTerminalSequences(text).split(/[\r\n\u2028\u2029]/u)) {
		const clean = line.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
		if (clean) return clean;
	}
	return "";
}

function promptAge(timestamp: number | undefined, now: number): string {
	if (timestamp === undefined || !Number.isFinite(timestamp)) return "";
	const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000));
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function renderStickyPrompt(prompt: PromptPreview, width: number, theme: Theme, now = Date.now()): string {
	if (width <= 0) return "";
	const marker = width === 1 ? PROMPT_MARKER : `${PROMPT_MARKER} `;
	const note = prompt.images ? `${prompt.text ? " " : ""}[${prompt.images} ${prompt.images === 1 ? "image" : "images"}]` : "";
	const age = promptAge(prompt.timestamp, now);
	const minimumBodyWidth = marker.length + (prompt.text ? 1 : 0);
	const ageSuffix = age && minimumBodyWidth + age.length + 1 <= width ? ` ${age}` : "";
	const imageSuffix = minimumBodyWidth + ageSuffix.length + note.length <= width ? note : "";
	// The preview is plain text; discard the resets Pi inserts when it truncates, before applying the theme.
	const text = stripTerminalSequences(truncateToWidth(prompt.text, width - marker.length - imageSuffix.length - ageSuffix.length, "…"));
	const pad = " ".repeat(width - marker.length - visibleWidth(text) - imageSuffix.length - ageSuffix.length);
	return theme.bg("selectedBg", theme.style(marker, { fg: PROMPT_LAVENDER }) +
		theme.fg("text", text) + theme.fg("muted", imageSuffix + pad + ageSuffix));
}

/** Pi paints a cropped Kitty placement on the top row when its original anchor was scrolled off. */
export function isNativeImageRow(line: string): boolean {
	return line.includes("\x1b_G") || line.includes("\x1b]1337;File=");
}

/** Check the private Container snapshot really is the concatenation used by Pi's layout. */
function matchesParts(render: ContainerRender): boolean {
	let row = 0;
	for (const part of render.parts) {
		for (const line of part) {
			if (render.lines[row++] !== line) return false;
		}
	}
	return row === render.lines.length;
}

export class StickyPromptBar {
	theme?: Theme;
	enabled = true;
	private failed = false;
	private verified = false;
	private readonly chats = new WeakMap<object, ChatContainer>();
	private readonly prompts = new WeakMap<object, RenderedPrompt>();
	private positions = new WeakMap<object, PositionCache>();

	clearPositions(): void {
		this.positions = new WeakMap<object, PositionCache>();
	}

	beforeAdd(mode: InteractiveChat, message: UserMessage): number | undefined {
		// /resume and /fork build the new transcript before the next extension UI binds its theme.
		if (this.failed) return undefined;
		try {
			if (message.role !== "user") return undefined;
			const children = mode.chatContainer.children;
			if (!Array.isArray(children)) throw new Error();
			return children.length;
		} catch {
			this.failed = true;
			return undefined;
		}
	}

	/** Record actual appended chat components, not the session branch (which can render in a different order). */
	record(mode: InteractiveChat, message: UserMessage, from: number, options?: { timestamp?: string }): void {
		if (this.failed) return;
		try {
			const chat = mode.chatContainer;
			this.chats.set(mode.documentContainer, chat);
			const appended = chat.children.slice(from);
			if (appended.length === 0) return; // Pi drew no rows for this entry (e.g. textless attachments).
			const isPrompt = (component: object) => component instanceof UserMessageComponent || component instanceof SkillInvocationMessageComponent;
			const first = appended.find(isPrompt);
			const last = appended.at(-1)!;
			if (!first || !isPrompt(last)) throw new Error();
			const component = last as { text?: string; skillBlock?: { name: string } };
			const skillName = component.skillBlock?.name;
			const text = component.text ?? (typeof skillName === "string" ? `/skill:${skillName}` : undefined);
			if (typeof text !== "string") throw new Error();
			this.prompts.set(first, {
				last,
				text: firstPromptLine(text),
				images: typeof message.content === "string" ? 0 : message.content.filter((block) => block.type === "image").length,
				timestamp: message.timestamp ?? (options?.timestamp ? Date.parse(options.timestamp) : undefined),
			});
		} catch {
			this.failed = true;
		}
	}

	draw(screen: string[], frame: LayoutFrame, width: number, viewport?: FrameViewport): string[] {
		if (!this.theme || !this.enabled || this.failed) return screen;
		try {
			const view = frame.root.children[0];
			const documentBox = view?.children[0];
			const scroll = frame.primaryScrollView;
			if (!view || !documentBox || !scroll || view.scrollView !== scroll) throw new Error();
			const chat = this.chats.get(documentBox.component);
			if (!chat) return screen; // No user message yet.
			if (view.clip.height < 2) return screen;
			const row = view.clip.y;
			// The fullscreen transcript is a top, full-width ScrollView with one flat document.
			if (frame.width !== width || frame.height !== screen.length || view.rect.x !== 0 || view.rect.y !== 0 ||
				view.clip.x !== 0 || row !== 0 || view.clip.width !== width || view.rect.width !== width ||
				view.rect.height !== scroll.viewportHeight || !Number.isSafeInteger(scroll.scrollTop) || scroll.scrollTop < 0 ||
				typeof scroll.isScrollbarVisible !== "boolean" || typeof screen[row] !== "string" ||
				!Array.isArray(view.scrollContentLines) || documentBox.lines !== view.scrollContentLines ||
				documentBox.rect.y !== -scroll.scrollTop || documentBox.rect.height !== view.scrollContentLines.length) throw new Error();
			if (scroll.scrollTop === 0 || isNativeImageRow(screen[row]) ||
				OSC133_PROMPT_START.test(view.scrollContentLines[scroll.scrollTop] ?? "")) return screen;
			const search = viewport?.activeSearch;
			const segments = search?.matches?.[search.selectedIndex]?.segments;
			if (Array.isArray(segments) && segments.some((segment) => segment?.row === scroll.scrollTop)) return screen;

			const document = (documentBox.component as ChatContainer).childLines;
			const chatRender = chat.childLines;
			if (!document || !chatRender || document.lines !== documentBox.lines ||
				document.width !== documentBox.rect.width || chatRender.width !== document.width) throw new Error();
			let cache = this.positions.get(documentBox.component);
			if (cache?.document !== document || cache.chat !== chatRender) {
				cache = { document, chat: chatRender, positions: this.buildPositions(document, chat, chatRender) };
				this.positions.set(documentBox.component, cache);
			}
			const prompt = promptAbove(cache.positions, scroll.scrollTop);
			if (!prompt) return screen;
			const barWidth = width - Number(scroll.isScrollbarVisible);
			if (barWidth <= 0) return screen;
			const line = renderStickyPrompt(prompt, barWidth, this.theme);
			if (visibleWidth(line) !== barWidth) throw new Error();
			const result = [...screen];
			result[row] = barWidth === width ? line : compositeTuiLine(screen[row], line, 0, barWidth, width);
			return result;
		} catch {
			this.failed = true;
			return screen;
		}
	}

	private buildPositions(document: ContainerRender, chat: ChatContainer, layout: ContainerRender): PromptPosition[] {
		const chatIndex = document.children.indexOf(chat);
		if (chatIndex < 0 || document.parts.length !== document.children.length || layout.parts.length !== layout.children.length ||
			document.parts[chatIndex]!.length !== layout.lines.length) throw new Error();
		if (!this.verified) {
			if (!matchesParts(document) || !matchesParts(layout) ||
				!document.parts[chatIndex]!.every((line, index) => line === layout.lines[index])) throw new Error();
			this.verified = true;
		}
		const chatStart = document.parts.slice(0, chatIndex).reduce((rows, part) => rows + part.length, 0);
		const positions: PromptPosition[] = [];
		let row = chatStart;
		let start = row;
		let current: RenderedPrompt | undefined;
		for (const [i, component] of layout.children.entries()) {
			const next = this.prompts.get(component);
			if (next) {
				if (current) throw new Error();
				current = next;
				start = row;
			}
			row += layout.parts[i]!.length;
			if (current?.last === component) {
				if (row > start) positions.push({ text: current.text, images: current.images, timestamp: current.timestamp, end: row });
				current = undefined;
			}
		}
		if (current || row - chatStart !== layout.lines.length) throw new Error();
		return positions;
	}
}

const STICKY_PROMPT_PATCH = Symbol.for("droid-ui.sticky-prompt-patch");
type ChatMethod = (this: InteractiveChat, message: UserMessage, options?: { timestamp?: string }, ...extra: unknown[]) => unknown;
type FrameMethod = (this: FrameViewport, screen: string[], layout: LayoutFrame, width: number, ...extra: unknown[]) => unknown;

/** The extension API has neither a transcript layout callback nor a non-interactive viewport overlay. */
export function setStickyPrompt(theme: Theme | undefined, enabled: boolean): void {
	try {
		const mode = InteractiveMode.prototype as unknown as {
			addMessageToChat: ChatMethod;
			[STICKY_PROMPT_PATCH]?: StickyPromptBar;
		};
		let bar = mode[STICKY_PROMPT_PATCH];
		if (!bar && theme) {
			const viewport = piTui.TuiAltScreen?.prototype as unknown as { compositeScrollToEndIndicator?: FrameMethod } | undefined;
			const draw = viewport?.compositeScrollToEndIndicator;
			const add = mode.addMessageToChat;
			if (!viewport || typeof draw !== "function" || typeof add !== "function") return;
			const installed = new StickyPromptBar();
			Object.defineProperty(mode, STICKY_PROMPT_PATCH, { value: installed });
			mode.addMessageToChat = function (...args) {
				const from = installed.beforeAdd(this, args[0]);
				const result = add.apply(this, args);
				if (from !== undefined) installed.record(this, args[0], from, args[1]);
				return result;
			};
			viewport.compositeScrollToEndIndicator = function (...args) {
				const stock = draw.apply(this, args);
				return this.mode === "fullscreen" && Array.isArray(stock) ? installed.draw(stock, args[1], args[2], this) : stock;
			};
			bar = installed;
		}
		if (bar) {
			bar.theme = theme;
			bar.enabled = enabled;
			if (!theme) bar.clearPositions();
		}
	} catch {
		// Missing or incompatible Pi internals: leave the normal transcript alone.
	}
}
