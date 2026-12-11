import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import "./pi-modules.ts";

const { isNativeImageRow, promptAbove, renderStickyPrompt, setStickyPrompt, StickyPromptBar } = await import("../extensions/droid-ui/sticky-prompt.ts");
const { InteractiveMode, SkillInvocationMessageComponent, Theme: PiTheme, UserMessageComponent } = await import("@earendil-works/pi-coding-agent");
const { stripTerminalSequences, TuiAltScreen, visibleWidth } = await import("@earendil-works/pi-tui");

const theme = {
	fg: (_token: string, text: string) => text,
	style: (text: string) => text,
	bg: (token: string, text: string) => {
		assert.equal(token, "selectedBg");
		return `\x1b[48;5;236m${text}\x1b[49m`;
	},
} as unknown as Theme;
const plain = stripTerminalSequences;

test("promptAbove treats the bar's covered row as hidden", () => {
	const first = { end: 4, text: "first", images: 0 };
	const second = { end: 29, text: "second", images: 0 };
	const newest = { end: 90, text: "newest", images: 0 };
	const prompts = [first, second, newest];
	for (const [top, expected] of [[120, newest], [90, newest], [89, newest], [88, second], [29, second], [28, second], [27, first], [4, first], [3, first], [2, undefined], [0, undefined]] as const) {
		assert.equal(promptAbove(prompts, top), expected, `viewport row ${top}`);
	}
	assert.equal(promptAbove([], 120), undefined);
});

test("renderStickyPrompt fits a marker, clipped wide graphemes, attachments and right-aligned age", () => {
	const coloredTheme = new PiTheme(
		{ text: "#e8e8e8", muted: "#a8a8a8", thinkingXhigh: "" } as ConstructorParameters<typeof PiTheme>[0],
		{ selectedBg: "#303030" } as ConstructorParameters<typeof PiTheme>[1],
		"truecolor",
	);
	const line = renderStickyPrompt({ text: "界👩‍💻".repeat(20), images: 2, timestamp: 0 }, 40, coloredTheme, 120_000);
	assert.equal(visibleWidth(line), 40);
	assert.match(plain(line), /^> (?:界|👩‍💻)+… \[2 images\] +2m$/u);
	assert.match(line, /^\x1b\[48;2;48;48;48m/);
	assert.match(line, /\x1b\[38;2;232;232;232m(?:界|👩‍💻)+…\x1b\[39m\x1b\[38;2;168;168;168m \[2 images\] +2m\x1b\[39m\x1b\[49m$/u);
	assert.doesNotMatch(line, /\x1b\[0m/);
	assert.equal(line.indexOf("\x1b[49m"), line.length - "\x1b[49m".length);
});

test("renderStickyPrompt pads narrow columns, drops details whole and handles missing or future timestamps", () => {
	assert.equal(plain(renderStickyPrompt({ text: "界界", images: 1 }, 4, theme)), "> … ");
	assert.equal(plain(renderStickyPrompt({ text: "界界", images: 2, timestamp: 0 }, 1, theme)), ">");
	assert.equal(renderStickyPrompt({ text: "Example", images: 0 }, 0, theme), "");
	assert.match(plain(renderStickyPrompt({ text: "Hello", images: 1, timestamp: 99 }, 30, theme, 0)), /Hello \[1 image\] +0m$/);
	assert.match(plain(renderStickyPrompt({ text: "Hello", images: 0, timestamp: 0 }, 30, theme, 3_660_000)), /Hello +1h$/);
	assert.equal(plain(renderStickyPrompt({ text: "Hello", images: 0, timestamp: NaN }, 10, theme)), "> Hello   ");
});

test("renderStickyPrompt uses days starting at 48 hours", () => {
	const prompt = { text: "Example", images: 0, timestamp: 0 };
	const threshold = 48 * 3_600_000;
	for (const [now, age] of [[threshold - 1, "47h"], [threshold, "2d"], [threshold + 24 * 3_600_000, "3d"]] as const) {
		assert.ok(plain(renderStickyPrompt(prompt, 20, theme, now)).endsWith(` ${age}`));
	}
});

type Chat = Parameters<InstanceType<typeof StickyPromptBar>["record"]>[0];
type Frame = Parameters<InstanceType<typeof StickyPromptBar>["draw"]>[1];

function fixture() {
	const bar = new StickyPromptBar();
	bar.theme = theme;
	const chat: Chat = { chatContainer: { children: [] }, documentContainer: { children: [] } };
	const header = {};
	const answer = {};
	const width = 40;
	chat.documentContainer.children.push(header, chat.chatContainer);
	const screen = ["Visible answer", "Another row", "Editor"];
	const draw = (frame: Frame, lines = screen) => bar.draw(lines, frame, width);
	function addPrompt(text: string, images = 0) {
		const message = { role: "user" as const, content: [{ type: "text" }, ...Array.from({ length: images }, () => ({ type: "image" }))] };
		const from = bar.beforeAdd(chat, message);
		if (text) chat.chatContainer.children.push(Object.assign(Object.create(UserMessageComponent.prototype), { text }));
		if (from !== undefined) bar.record(chat, message, from);
	}
	function render(parts: string[][], headerLines = ["Header"]): (top: number, scrollbar?: boolean) => Frame {
		const chatLines = parts.flat();
		chat.chatContainer.childLines = { lines: chatLines, width, parts, children: [...chat.chatContainer.children] };
		const lines = [...headerLines, ...chatLines];
		chat.documentContainer.childLines = { lines, width, parts: [headerLines, chatLines], children: [...chat.documentContainer.children] };
		return (top, isScrollbarVisible = false, height = 2) => {
			const rect = { x: 0, y: 0, width, height };
			const scroll = { scrollTop: top, isScrollbarVisible, viewportHeight: rect.height };
			const document = { component: chat.documentContainer, rect: { ...rect, y: -top, height: lines.length }, clip: rect, children: [], lines };
			const viewport = { component: {}, rect, clip: rect, children: [document], scrollView: scroll, scrollContentLines: lines };
			return { root: { component: {}, rect, clip: rect, children: [viewport] }, width, height: screen.length, primaryScrollView: scroll };
		};
	}
	return { bar, chat, screen, draw, addPrompt, answer, render };
}

test("StickyPromptBar uses rendered offsets, including headers, changed row heights and order", () => {
	const { chat, draw, render, addPrompt, answer, screen } = fixture();
	addPrompt("First question");
	chat.chatContainer.children.push(answer);
	addPrompt("\n \t \n\x1b[33mSecond 界\x1b[0m\nNot the preview", 2);
	chat.chatContainer.children.push({});
	let frame = render([["\x1b]133;A\x07first"], ["answer"], ["second", "more"], ["answer starts", "continues", "done"]]);
	assert.equal(draw(frame(1)), screen);
	assert.match(plain(draw(frame(3))[0]!), /^> First question /);
	assert.match(plain(draw(frame(4))[0]!), /^> Second 界 \[2 images\] /u);
	assert.deepEqual(draw(frame(5)).slice(1), screen.slice(1));
	assert.equal(screen[0], "Visible answer");
	chat.chatContainer.children.splice(1, 0, chat.chatContainer.children.pop()!);
	chat.chatContainer.children.push({});
	frame = render([["first"], ["notice"], ["expanded", "tool", "output"], ["second", "more"], ["another answer", "continues"]], ["Header", "extra"]);
	assert.match(plain(draw(frame(7))[0]!), /^> First question /);
	assert.match(plain(draw(frame(8))[0]!), /^> Second 界 \[2 images\] /u);
});

test("StickyPromptBar ignores textless entries Pi omitted and components painted with zero rows", () => {
	const { chat, draw, render, addPrompt, answer, screen } = fixture();
	addPrompt("", 1);
	chat.chatContainer.children.push(answer);
	assert.equal(draw(render([["reply", "reply", "reply"]])(2)), screen);
	addPrompt("Visible prompt", 2);
	addPrompt("Unrendered markdown");
	addPrompt("", 1);
	chat.chatContainer.children.push({});
	const result = draw(render([["reply"], ["visible"], [], ["another reply", "continues", "done"]])(3));
	assert.match(plain(result[0]!), /^> Visible prompt \[2 images\] /);
});

test("StickyPromptBar counts a skill invocation and its user text as one prompt", () => {
	const { bar, chat, draw, render, addPrompt, answer } = fixture();
	addPrompt("Earlier prompt");
	chat.chatContainer.children.push(answer);
	const message = { role: "user" as const, content: "skill invocation and user text" };
	const from = bar.beforeAdd(chat, message)!;
	chat.chatContainer.children.push(Object.assign(Object.create(SkillInvocationMessageComponent.prototype), { skillBlock: { name: "fixture" } }),
		{}, Object.assign(Object.create(UserMessageComponent.prototype), { text: "Use this skill to make a list" }));
	bar.record(chat, message, from);
	chat.chatContainer.children.push({});
	const frame = render([["earlier"], ["answer"], ["skill", "skill body"], [""], ["user", "more"], ["reply", "done"]]);
	assert.match(plain(draw(frame(6))[0]!), /^> Earlier prompt /);
	assert.match(plain(draw(frame(7))[0]!), /^> Use this skill to make a list /);
});

test("StickyPromptBar records restored prompts before the replacement session binds its UI", () => {
	const { bar, chat, draw, render, addPrompt, answer, screen } = fixture();
	bar.theme = undefined;
	addPrompt("Resumed prompt");
	chat.chatContainer.children.push(answer);
	const frame = render([["prompt"], ["answer", "continues", "done"]])(2);
	assert.equal(draw(frame), screen);
	bar.theme = theme;
	assert.match(plain(draw(frame)[0]!), /^> Resumed prompt /);
});

test("StickyPromptBar appears as a growing answer pushes its prompt past the viewport", () => {
	const { chat, draw, render, addPrompt, answer, screen } = fixture();
	addPrompt("Live prompt");
	chat.chatContainer.children.push(answer);
	const message = ["\x1b]133;A\x07prompt row 1", "prompt row 2"];
	assert.equal(draw(render([message, ["first streamed line"]])(1)), screen);
	assert.match(plain(draw(render([message, ["first streamed line"]])(2))[0]!), /^> Live prompt /);
	assert.match(plain(draw(render([message, ["first streamed line", "more text", "more text"]])(4))[0]!), /^> Live prompt /);
});

test("StickyPromptBar yields on prompt and reply jump rows and in a one-row viewport", () => {
	const { chat, draw, render, addPrompt, answer, screen } = fixture();
	addPrompt("Earlier prompt");
	chat.chatContainer.children.push(answer);
	addPrompt("Jump target");
	chat.chatContainer.children.push({});
	const frame = render([["earlier"], ["reply"], ["\x1b]133;A\x07prompt", "prompt end"], ["\x1b]133;A\x1b\\reply", "continues", "done"]]);
	assert.equal(draw(frame(3)), screen);
	assert.match(plain(draw(frame(4))[0]!), /^> Jump target /);
	assert.equal(draw(frame(5)), screen);
	assert.match(plain(draw(frame(6))[0]!), /^> Jump target /);
	assert.equal(draw(frame(6, false, 1)), screen);
});

test("StickyPromptBar leaves the scrollbar cell alone and does not change the scroll position", () => {
	const { chat, draw, render, addPrompt, answer } = fixture();
	addPrompt("Above");
	chat.chatContainer.children.push(answer);
	const frame = render([["prompt"], ["answer", "continues", "done"]])(2, true);
	const lines = [" ".repeat(39) + "│", "Second", "Editor"];
	const result = draw(frame, lines);
	assert.match(plain(result[0]!), /^> Above +│$/);
	assert.equal(frame.primaryScrollView?.scrollTop, 2);
	assert.equal(lines[0], " ".repeat(39) + "│");
});

test("StickyPromptBar yields only on a native image row and reappears on text", () => {
	const { chat, draw, render, addPrompt, answer } = fixture();
	addPrompt("Above");
	chat.chatContainer.children.push(answer);
	const frame = render([["prompt"], ["image", "text fallback", "answer", "continues"]])(2);
	for (const imageLine of ["\x1b_Ga=p;\x1b\\", "\x1b[2A\x1b]1337;File=example\x07"]) {
		const lines = [imageLine, "Second", "Editor"];
		assert.equal(isNativeImageRow(imageLine), true);
		assert.equal(draw(frame, lines), lines);
	}
	const lines = ["[Image preview unavailable]", "Second", "Editor"];
	assert.equal(isNativeImageRow(lines[0]!), false);
	assert.match(plain(draw(frame, lines)[0]!), /^> Above /);
});

test("StickyPromptBar stops for the run after a topology mismatch or a failed one-time self-check", () => {
	for (const mismatch of ["layout", "parts", "theme"] as const) {
		const { bar, chat, draw, render, addPrompt, answer, screen } = fixture();
		addPrompt("Above");
		chat.chatContainer.children.push(answer);
		const frame = render([["prompt"], ["reply", "continues", "done"]]);
		const broken = frame(2);
		if (mismatch === "layout") broken.primaryScrollView = undefined;
		if (mismatch === "parts") chat.chatContainer.childLines!.parts = [["bad"], ["reply", "continues", "done"]];
		if (mismatch === "theme") bar.theme = { ...theme, bg() { throw new Error("theme unavailable"); } } as unknown as Theme;
		assert.equal(draw(broken), screen);
		bar.theme = theme;
		assert.equal(draw(render([["prompt"], ["reply", "continues", "done"]])(2)), screen);
	}
});

test("StickyPromptBar reuses positions for view-only frames and respects the toggle", () => {
	const { bar, chat, draw, render, addPrompt, answer, screen } = fixture();
	addPrompt("Above");
	chat.chatContainer.children.push(answer);
	const frame = render([["prompt"], ["reply", "continues", "done", "end"]]);
	assert.match(plain(draw(frame(2))[0]!), /^> Above /);
	const layout = chat.chatContainer.childLines!;
	const parts = layout.parts;
	let reads = 0;
	Object.defineProperty(layout, "parts", { get: () => { reads++; return parts; } });
	assert.match(plain(draw(frame(3))[0]!), /^> Above /);
	assert.equal(reads, 0, "must not scan parts on scroll");
	bar.enabled = false;
	assert.equal(draw(frame(3)), screen);
	bar.enabled = true;
	assert.match(plain(draw(frame(3))[0]!), /^> Above /);
	assert.equal(reads, 0);
	bar.clearPositions();
	assert.match(plain(draw(frame(3))[0]!), /^> Above /);
	assert.ok(reads > 0, "must rebuild after clearing positions even if Pi kept the rendered lines");
});

test("setStickyPrompt wrappers preserve Pi's receiver, arguments and stock results", (t) => {
	const receiver = { mode: "fullscreen" };
	const extra = { future: true };
	const result = Symbol("stock result");
	const assistant = { role: "assistant" };
	const mode = InteractiveMode.prototype as unknown as { addMessageToChat(...args: unknown[]): unknown };
	const viewport = TuiAltScreen.prototype as unknown as { compositeScrollToEndIndicator(...args: unknown[]): unknown };
	const add = t.mock.method(mode, "addMessageToChat", () => result);
	const paint = t.mock.method(viewport, "compositeScrollToEndIndicator", (...args: unknown[]) => args[0]);
	setStickyPrompt(theme, false);
	assert.equal(mode.addMessageToChat.call(receiver, assistant, undefined, extra), result);
	assert.deepEqual(add.mock.calls[0]!.arguments, [assistant, undefined, extra]);
	assert.equal(add.mock.calls[0]!.this, receiver);
	const stock = ["stock screen"];
	assert.equal(viewport.compositeScrollToEndIndicator.call(receiver, stock, undefined, 12, extra), stock);
	assert.deepEqual(paint.mock.calls[0]!.arguments, [stock, undefined, 12, extra]);
	assert.equal(paint.mock.calls[0]!.this, receiver);
	assert.equal(viewport.compositeScrollToEndIndicator.call(receiver, result), result);
});
