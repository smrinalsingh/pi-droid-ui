import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";

test("StickyPromptBar draws over a real pi-tui ScrollView of a Container", async (t) => {
	let tui: typeof import("@earendil-works/pi-tui");
	try {
		await import("./pi-modules.ts");
		tui = await import("@earendil-works/pi-tui");
	} catch (error) {
		if (["ENOENT", "ERR_MODULE_NOT_FOUND"].includes((error as NodeJS.ErrnoException).code ?? "")) {
			t.skip("pi-tui could not be resolved");
			return;
		}
		throw error;
	}
	const { Container, ScrollView, Text, VStack, stripTerminalSequences } = tui;
	const { renderLayoutFrame } = await import(new URL("./layout.js", import.meta.resolve("@earendil-works/pi-tui")).href);
	const { UserMessageComponent } = await import("@earendil-works/pi-coding-agent");
	const { StickyPromptBar } = await import("../extensions/droid-ui/sticky-prompt.ts");

	const bar = new StickyPromptBar();
	bar.theme = { fg: (_token: string, text: string) => text, style: (text: string) => text,
		bg: (_token: string, text: string) => `\x1b[48;5;236m${text}\x1b[49m` } as unknown as Theme;
	const documentContainer = new Container();
	const chatContainer = new Container();
	const chat = { documentContainer, chatContainer } as unknown as Parameters<typeof bar.record>[0];
	documentContainer.addChild(new Text("Header", 0, 0));
	documentContainer.addChild(chatContainer);
	const message = { role: "user" as const, content: "Fixture prompt" };
	const from = bar.beforeAdd(chat, message)!;
	chatContainer.addChild(Object.assign(Object.create(UserMessageComponent.prototype), {
		text: message.content,
		render: () => ["\x1b]133;A\x07Fixture prompt"],
	}));
	bar.record(chat, message, from);
	chatContainer.addChild(new Text("First answer row\nSecond answer row\nThird answer row\nFourth answer row", 0, 0));

	const scroll = new ScrollView(documentContainer, { primary: true, scrollbar: "always" });
	const root = new VStack([{ component: scroll, basis: 0, grow: 1 }, new Text("Editor", 0, 0)]);
	const layout = () => renderLayoutFrame(root, 40, 4, () => {});
	layout(); // ScrollView clamps to the height of its last layout.
	scroll.scrollTo(1);
	const jump = layout();
	assert.equal(bar.draw(jump.lines, jump, jump.width), jump.lines);
	scroll.scrollTo(2);
	const frame = layout();
	const draw = (selectedIndex: number) => bar.draw(frame.lines, frame, frame.width, {
		mode: "fullscreen", activeSearch: { selectedIndex, matches: [{ segments: [{ row: 2 }] }, { segments: [{ row: 3 }] }] },
	});
	assert.match(stripTerminalSequences(frame.lines[0]), /^First answer row/);
	assert.equal(draw(0), frame.lines, "the selected match on the covered row stays visible");
	const lines = draw(1);
	assert.match(stripTerminalSequences(lines[0]!), /^> Fixture prompt +[│┃█]$/u);
	assert.deepEqual(lines.slice(1), frame.lines.slice(1));
	assert.equal(scroll.scrollTop, 2);
});
