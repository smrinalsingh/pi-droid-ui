import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { KeybindingsManager as PiKeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";
import { piKeybindings } from "./pi-modules.ts";

const { createEventBus, CustomEditor } = await import("@earendil-works/pi-coding-agent");
const { KeybindingsManager }: { KeybindingsManager: typeof PiKeybindingsManager } = await import(piKeybindings);
const { DroidPromptEditor } = await import("../extensions/droid-ui/editor.ts");

const tui = { requestRender() {} } as unknown as TUI;
const plain = (text: string) => text;
const editorTheme: EditorTheme = {
	borderColor: plain,
	selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain },
};
const droidTheme = { fg: (_color: string, text: string) => text, bold: plain } as unknown as Theme;
const BACKSPACE = "\x7f";
const DELETE = "\x1b[3~";
const LEFT = "\x1b[D";
const UNDO = "\x1f";
const PASTE_IMAGE = "\x16";
const PAGE_DOWN = "\x1b[6~";

function makeEditor(keybindings = new KeybindingsManager()) {
	const events = createEventBus();
	return { editor: new DroidPromptEditor(tui, editorTheme, keybindings, droidTheme, events), events };
}

function setDraft(editor: InstanceType<typeof CustomEditor>, draft: string, left = 0): void {
	editor.setText(draft);
	for (let i = 0; i < left; i++) editor.handleInput(LEFT);
}

function resetMarkerDeletionCheck(t: TestContext): void {
	const cacheKey = Symbol.for("droid-ui.marker-deletion-verified");
	const previous = Object.getOwnPropertyDescriptor(process, cacheKey);
	Reflect.deleteProperty(process, cacheKey);
	t.after(() => {
		if (previous) Object.defineProperty(process, cacheKey, previous);
		else Reflect.deleteProperty(process, cacheKey);
	});
}

test("paste-image offers the configured key to the real synchronous event bus before stock paste", () => {
	const { editor, events } = makeEditor(new KeybindingsManager({ "app.clipboard.pasteImage": "ctrl+g" }));
	let captures = 0;
	events.on("image-paste:capture", (request) => {
		assert.deepEqual(request, { handled: false });
		(request as { handled: boolean }).handled = true;
		captures++;
	});
	editor.onPasteImage = () => assert.fail("the listener claimed the paste key");
	editor.handleInput(PASTE_IMAGE);
	assert.equal(captures, 0, "the default key was replaced");
	editor.handleInput("\x07");
	assert.equal(captures, 1);
});

test("paste-image with no listener falls through to Pi's stock hook", () => {
	const { editor } = makeEditor();
	let pastes = 0;
	const stock = () => { pastes++; };
	editor.onPasteImage = stock;
	editor.handleInput(PASTE_IMAGE);
	assert.equal(pastes, 1);
	assert.equal(editor.onPasteImage, stock);
});

test("paste-image with a listener that does not claim the key falls through", () => {
	const { editor, events } = makeEditor();
	const calls: string[] = [];
	events.on("image-paste:capture", () => { calls.push("offer"); });
	editor.onPasteImage = () => { calls.push("stock"); };
	editor.handleInput(PASTE_IMAGE);
	assert.deepEqual(calls, ["offer", "stock"]);
});

test("extension shortcuts take precedence over image paste and marker deletion", () => {
	const { editor, events } = makeEditor();
	const calls: string[] = [];
	setDraft(editor, "[Image 1]");
	editor.onExtensionShortcut = (data) => { calls.push(data); return true; };
	events.on("image-paste:capture", () => { calls.push("capture"); });
	editor.onPasteImage = () => { calls.push("stock"); };
	editor.handleInput(PASTE_IMAGE);
	editor.handleInput(BACKSPACE);
	assert.deepEqual(calls, [PASTE_IMAGE, BACKSPACE]);
	assert.equal(editor.getText(), "[Image 1]");
	assert.equal(Object.hasOwn(editor, "handleBackspace"), false);
});

test("an open autocomplete list gets PageDown before the paste-image binding", async () => {
	const { editor, events } = makeEditor(new KeybindingsManager({ "app.clipboard.pasteImage": "pageDown" }));
	const items = Array.from({ length: 12 }, (_, index) => ({ label: `option-${index}`, value: `option-${index}` }));
	editor.setAutocompleteProvider({
		async getSuggestions() { return { items, prefix: "" }; },
		applyCompletion(_lines, _line, _col, item) {
			return { lines: [item.value], cursorLine: 0, cursorCol: item.value.length };
		},
	});
	const calls: string[] = [];
	events.on("image-paste:capture", () => { calls.push("capture"); });
	editor.onPasteImage = () => { calls.push("stock"); };
	editor.handleInput("\t");
	await setImmediate();
	assert.equal(editor.isShowingAutocomplete(), true);
	editor.handleInput(PAGE_DOWN);
	editor.handleInput("\t");
	assert.deepEqual(calls, []);
	assert.match(editor.getText(), /^option-[1-9]/, "PageDown moved off the first option");
});

test("installed Pi still exposes the private char-delete and segment seams", () => {
	const { editor } = makeEditor();
	const stock = editor as unknown as Record<string, unknown>;
	for (const [name, arity] of [["handleBackspace", 0], ["handleForwardDelete", 0], ["segment", 2]] as const) {
		const method = stock[name];
		assert.ok(typeof method === "function", `Pi's ${name} method is missing; check the image-marker seam`);
		assert.equal(method.length, arity, `Pi's ${name} signature changed; check the image-marker seam`);
		assert.equal(Object.hasOwn(editor, name), false, `Pi's ${name} is now an own member; check the image-marker seam`);
	}
});

test("a changed private segment shape falls back to ordinary Backspace", () => {
	const { editor } = makeEditor();
	setDraft(editor, "[Image 1]");
	const stock = editor as unknown as { segment: (...args: unknown[]) => unknown };
	const segment = stock.segment;
	stock.segment = (...args) => segment.apply(editor, args);
	editor.handleInput(BACKSPACE);
	assert.equal(editor.getText(), "[Image 1");
});

test("the marker deletion self-check passes on installed Pi and runs once, lazily", async (t) => {
	resetMarkerDeletionCheck(t);
	type EditorArgs = ConstructorParameters<typeof DroidPromptEditor>;
	const constructions: EditorArgs[] = [];
	function trackConstructions(EditorClass: typeof DroidPromptEditor) {
		return class extends EditorClass {
			constructor(...args: EditorArgs) {
				super(...args);
				constructions.push(args);
			}
		};
	}
	const args = [tui, editorTheme, new KeybindingsManager(), droidTheme, createEventBus(), () => "auto"] satisfies EditorArgs;
	const TrackedEditor = trackConstructions(DroidPromptEditor);
	const editor = new TrackedEditor(...args);
	setDraft(editor, "ordinary text");
	editor.handleInput(BACKSPACE);
	setDraft(editor, "a [Image 1] b", 11);
	editor.onExtensionShortcut = () => true;
	editor.handleInput(DELETE);
	assert.equal(constructions.length, 1, "ordinary input and consumed shortcuts do not trigger the check");
	editor.onExtensionShortcut = undefined;
	editor.handleInput(DELETE);
	assert.equal(editor.getText(), "a  b");
	assert.deepEqual(constructions, [args, args], "the same class and arguments were used for the scratch editor");

	const reloaded = await import(new URL("../extensions/droid-ui/editor.ts?reloaded", import.meta.url).href) as typeof import("../extensions/droid-ui/editor.ts");
	assert.notEqual(reloaded.DroidPromptEditor, DroidPromptEditor);
	const ReloadedEditor = trackConstructions(reloaded.DroidPromptEditor);
	const next = new ReloadedEditor(...args);
	for (const prompt of [editor, next]) {
		setDraft(prompt, "[Image 1]");
		prompt.handleInput(BACKSPACE);
		assert.equal(prompt.getText(), "");
	}
	assert.equal(constructions.length, 3, "a passing result is reused after reload");
});

test("a same-shape deletion change fails the self-check and stays on stock deletion", (t) => {
	resetMarkerDeletionCheck(t);
	class ChangedEditor extends DroidPromptEditor {}
	const stock = CustomEditor.prototype as unknown as { handleBackspace: (this: InstanceType<typeof CustomEditor>) => void };
	let hookedBackspaces = 0;
	Object.defineProperty(ChangedEditor.prototype, "handleBackspace", {
		value(this: InstanceType<typeof CustomEditor>) {
			// Emulate stock deletion no longer using the temporarily shadowed segment method.
			if (Object.hasOwn(this, "segment")) {
				hookedBackspaces++;
				Reflect.deleteProperty(this, "segment");
			}
			stock.handleBackspace.call(this);
		},
	});
	const editor = new ChangedEditor(tui, editorTheme, new KeybindingsManager(), droidTheme, createEventBus());
	for (let i = 0; i < 2; i++) {
		setDraft(editor, "[Image 1]");
		editor.handleInput(BACKSPACE);
		assert.equal(editor.getText(), "[Image 1");
	}
	assert.equal(hookedBackspaces, 1, "only the scratch Backspace used the hook");

	const next = new DroidPromptEditor(tui, editorTheme, new KeybindingsManager(), droidTheme, createEventBus());
	setDraft(next, "a [Image 1] b", 11);
	next.handleInput(DELETE);
	assert.equal(next.getText(), "a Image 1] b", "the failure also disables forward deletion on another editor");
});

test("a throwing marker deletion self-check falls back and is not retried", (t) => {
	resetMarkerDeletionCheck(t);
	let constructions = 0;
	class ThrowingEditor extends DroidPromptEditor {
		constructor(...args: ConstructorParameters<typeof DroidPromptEditor>) {
			super(...args);
			if (++constructions > 1) throw new Error("scratch constructor failed");
		}
	}
	const editor = new ThrowingEditor(tui, editorTheme, new KeybindingsManager(), droidTheme, createEventBus());
	for (let i = 0; i < 2; i++) {
		setDraft(editor, "[Image 1]");
		editor.handleInput(BACKSPACE);
		assert.equal(editor.getText(), "[Image 1");
	}
	assert.equal(constructions, 2);
});

const deletionCases = [
	["Backspace in the middle of a line", "a [Image 17] b", 2, BACKSPACE, "a  b", { line: 0, col: 2 }],
	["Backspace at a logical line end", "a [Image 1]\nb", 0, BACKSPACE, "a \nb", { line: 0, col: 2 }],
	["Delete before a marker", "a [Image 2] b", 11, DELETE, "a  b", { line: 0, col: 2 }],
] as const;

for (const [name, draft, left, key, expected, cursor] of deletionCases) {
	test(`${name} removes the whole marker in one undoable change`, () => {
		const { editor } = makeEditor();
		setDraft(editor, draft, left);
		if (draft.includes("\n")) {
			editor.handleInput("\x1b[A");
			editor.handleInput("\x1b[F");
		}
		const before = editor.getCursor();
		const changes: string[] = [];
		editor.onChange = (text) => { changes.push(text); };
		editor.handleInput(key);
		assert.equal(editor.getText(), expected);
		assert.deepEqual(editor.getCursor(), cursor);
		assert.deepEqual(changes, [expected]);
		assert.equal(Object.hasOwn(editor, "segment"), false);
		editor.handleInput(UNDO);
		assert.equal(editor.getText(), draft);
		assert.deepEqual(editor.getCursor(), before);
	});
}

for (const draft of ["[Image 0]", "[Image 01]", "[image 1]", "[paste #1 +3 lines]"]) {
	test(`Backspace after literal ${draft} deletes just one character`, () => {
		const { editor } = makeEditor();
		setDraft(editor, draft);
		editor.handleInput(BACKSPACE);
		assert.equal(editor.getText(), draft.slice(0, -1));
	});
}

test("Backspace inside a marker deletes just one character", () => {
	const { editor } = makeEditor();
	setDraft(editor, "[Image 12]", 2);
	editor.handleInput(BACKSPACE);
	assert.equal(editor.getText(), "[Image 2]");
});

test("image-marker deletion and undo preserve Pi's real paste markers and their expansion", () => {
	const { editor } = makeEditor();
	const pasted = "pasted\n".repeat(11);
	editor.handleInput(`\x1b[200~${pasted}\x1b[201~`);
	assert.equal(editor.getText(), "[paste #1 +12 lines]");
	editor.insertTextAtCursor("[Image 1]");
	editor.handleInput(BACKSPACE);
	assert.equal(editor.getText(), "[paste #1 +12 lines]");
	assert.equal(editor.getExpandedText(), pasted);
	editor.handleInput(UNDO);
	assert.equal(editor.getExpandedText(), `${pasted}[Image 1]`);
	editor.handleInput(BACKSPACE);
	editor.handleInput(BACKSPACE);
	assert.equal(editor.getText(), "", "Pi still deletes its own marker atomically");
});

for (const [name, key] of [["word-delete", "\x17"], ["kill-line", "\x15"]]) {
	test(`${name} on an image-marker boundary keeps Pi's stock behavior`, () => {
		const { editor } = makeEditor();
		const stock = new CustomEditor(tui, editorTheme, new KeybindingsManager());
		for (const prompt of [editor, stock]) {
			setDraft(prompt, "a [Image 2]");
			prompt.handleInput(key);
		}
		assert.equal(editor.getText(), stock.getText());
		assert.deepEqual(editor.getCursor(), stock.getCursor());
	});
}
