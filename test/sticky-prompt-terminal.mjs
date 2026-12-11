// Offline smoke test with the installed Pi 1.8.0. Optionally pass a directory for the ANSI captures.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const version = "1.8.0";
const install = process.env.PI_MANAGED_INSTALL_ROOT ?? join(homedir(), ".pi", "agent", "install");
const pi = join(install, "releases", version, "node_modules", "@earendil-works", "pi-coding-agent");
const cli = join(pi, "dist", "bundle", "cli.js");
const output = process.argv[2] ? resolve(process.argv[2]) : undefined;
const root = fileURLToPath(new URL("../", import.meta.url));
if (spawnSync("tmux", ["-V"], { stdio: "ignore" }).status !== 0 || !existsSync(cli) ||
	JSON.parse(readFileSync(join(pi, "package.json"), "utf8")).version !== version) {
	console.log(`SKIP: tmux and the managed Pi ${version} release are required`);
	process.exit(0);
}

const scratch = mkdtempSync(join(tmpdir(), "droid-prompt-"));
const socket = `droid-prompt-${process.pid}`;
const cwd = join(scratch, "workspace");
const agent = join(scratch, "agent");
const sessions = join(scratch, "sessions");
const home = join(scratch, "home");
const workTmp = join(scratch, "tmp");
const runtime = join(scratch, "runtime");
const session = join(sessions, "fixture.jsonl");
const tmuxConf = join(scratch, "tmux.conf");
// Pass an allowlist: no parent PI_RC/PI_SUBAGENT*, provider credentials, tmux state or user config.
const env = {
	HOME: home,
	PATH: process.env.PATH,
	LANG: "en_US.UTF-8",
	SHELL: "/bin/sh",
	TMPDIR: workTmp,
	TMUX_TMPDIR: scratch,
	XDG_RUNTIME_DIR: runtime,
	XDG_CONFIG_HOME: join(home, ".config"),
	XDG_CACHE_HOME: join(home, ".cache"),
	XDG_DATA_HOME: join(home, ".local", "share"),
	PI_CODING_AGENT_DIR: agent,
	PI_CODING_AGENT_SESSION_DIR: sessions,
	PI_OFFLINE: "1",
	PI_TRUE_COLOR: "1",
	PI_IMAGE_PROTOCOL: "none",
	GIT_CONFIG_NOSYSTEM: "1",
};

function tmux(...args) {
	const result = spawnSync("tmux", ["-u", "-L", socket, "-f", tmuxConf, ...args], { cwd, env, encoding: "utf8" });
	assert.equal(result.status, 0, `tmux ${args[0]}: ${result.stderr || result.error || "failed"}`);
	return result.stdout;
}

function capture(mode, ansi = false) {
	return tmux("capture-pane", "-p", ...(ansi ? ["-e"] : []), "-t", `${mode}:0.0`);
}

async function paneUntil(mode, label, check) {
	let pane = "";
	for (let i = 0; i < 100; i++) {
		pane = capture(mode);
		if (check(pane.split("\n")[0], pane)) return pane;
		await sleep(50);
	}
	assert.fail(`${label}; last pane:\n${pane}`);
}

function keys(mode, ...args) {
	tmux("send-keys", "-t", `${mode}:0.0`, ...args);
}

function mouse(mode, sequence) {
	keys(mode, "-H", ...Array.from(Buffer.from(sequence), (byte) => byte.toString(16)));
}

function command(mode, cmd) {
	keys(mode, "-l", cmd);
	keys(mode, "Enter");
}

async function jumpBackTo(promptStart) {
	for (let i = 0; i < 8; i++) {
		const before = capture("fullscreen");
		keys("fullscreen", "C-Up");
		// Pi's prompt jump also stops on assistant/tool boundaries.
		const pane = await paneUntil("fullscreen", "previous marked transcript position", (_row, pane) => pane !== before);
		if (promptStart.test(pane.split("\n")[0])) return pane;
	}
	assert.fail(`Could not jump back to visible prompt ${promptStart}`);
}

function scrollRow(direction) {
	mouse("fullscreen", `\x1b[<${direction === "up" ? 64 : 65};10;10M`);
}

function shot(name, mode = "fullscreen") {
	const ansi = capture(mode, true);
	assert.match(ansi, /\x1b\[[0-9;]*m/u, `${name} must contain colour`);
	if (output) writeFileSync(join(output, `${name}.ansi`), ansi);
	return ansi;
}

function makeSession() {
	const now = Date.now();
	const iso = new Date(now - 7_200_000).toISOString();
	const entries = [{ type: "session", version: 3, id: "sticky-prompt-fixture", timestamp: iso, cwd }];
	function entry(message) {
		entries.push({ type: "message", id: entries.length.toString(16).padStart(8, "0"), parentId: entries.at(-1).type === "session" ? null : entries.at(-1).id,
			timestamp: new Date(message.timestamp).toISOString(), message });
	}
	const text = (text) => ({ type: "text", text });
	const image = { type: "image", mimeType: "image/png", data: "" }; // Fixture metadata; Pi doesn't display user image bytes.
	const assistant = (content, stopReason = "stop") => ({
		role: "assistant", content, api: "anthropic-messages", provider: "anthropic", model: "claude-sonnet-4-6",
		usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason, timestamp: now - 60_000,
	});
	for (const [index, tag, prompt, age] of [
		[1, "First", "FIRST: name a quiet forest", 3 * 24 * 3_600_000],
		[2, "Second", "SECOND: list the birds\nInclude one small example.", 3_700_000],
		[3, "Latest", `LATEST: 界🌱 ${"山と海の風景 ".repeat(9)}\nKeep the reply gentle and brief.`, 150_000],
	]) {
		entry({ role: "user", content: index === 3 ? [text(prompt), image, image] : [text(prompt)], timestamp: now - age });
		if (index === 3) {
			entry(assistant([{ type: "toolCall", id: "call_fixture", name: "bash", arguments: { command: "printf sample" } }], "toolUse"));
			entry({ role: "toolResult", toolCallId: "call_fixture", toolName: "bash", content: [text(Array.from({ length: 18 }, (_, i) => `Tool fixture row ${i + 1}`).join("\n"))], isError: false, timestamp: now - 90_000 });
		}
		const body = Array.from({ length: 32 }, (_, i) => `${tag} fixture answer paragraph ${i + 1}.`);
		entry(assistant([text([...body, `${tag} fixture answer complete.`].join("\n\n"))]));
	}
	writeFileSync(session, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

function start(mode, name = mode, file = session) {
	const args = [process.execPath, cli, "--agent-dir", agent, "--session-dir", sessions, "--session", file,
		"--tui-mode", mode, "--model", "anthropic/claude-sonnet-4-6", "--no-approve", "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates",
		"--no-context-files", "--no-themes", "-e", join(root, "extensions/droid-ui/index.ts"),
		"--theme", join(root, "themes/droid.json"), "--use-theme", "droid"];
	const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
	tmux("new-session", "-d", "-s", name, "-x", "86", "-y", "27", "-c", cwd, `exec ${args.map(quote).join(" ")}`);
}

const latest = /^> LATEST: .+\[2 images\] +\d+m[│┃█]?$/u;
const second = /^> SECOND: list the birds +\d+h[│┃█]?$/u;
const first = /^> FIRST: name a quiet forest +3d[│┃█]?$/u;
const latestStart = /^ +LATEST: 界🌱/u;
const secondStart = /^ +SECOND: list the birds +[│┃█]?$/u;
const settings = { quietStartup: true, fullscreenScrollbar: "always", fullscreenCopyOnSelect: false,
	fullscreenWheelScrollLines: 1, fullscreenExitOutput: "resume-hint", branchSummary: { skipPrompt: true } };
try {
	for (const dir of [cwd, agent, sessions, home, workTmp, runtime]) mkdirSync(dir, { mode: 0o700 });
	if (output) mkdirSync(output, { recursive: true });
	writeFileSync(tmuxConf, "set -g extended-keys on\nset -g extended-keys-format csi-u\n");
	writeFileSync(join(agent, "settings.json"), JSON.stringify(settings));
	writeFileSync(join(agent, "keybindings.json"), JSON.stringify({ "tui.altScreen.search": "ctrl+f" }));
	makeSession();
	const reportedVersion = spawnSync(process.execPath, [cli, "--version"], { cwd, env, encoding: "utf8" });
	assert.equal(reportedVersion.status, 0, reportedVersion.stderr);
	assert.equal(reportedVersion.stdout.trim(), version);
	start("fullscreen");
	await paneUntil("fullscreen", "newest prompt pinned at bottom", (row, pane) => latest.test(row) && pane.includes("Latest fixture answer complete."));
	shot("1-bottom");

	command("fullscreen", "/sticky-prompt");
	await paneUntil("fullscreen", "toggle removes the overlay and reports disabled", (row, pane) =>
		!latest.test(row) && pane.includes("Latest fixture answer complete.") && pane.includes("Sticky prompt disabled"));
	command("fullscreen", "/sticky-prompt");
	const bottom = await paneUntil("fullscreen", "toggle restores the overlay and reports enabled", (row, pane) =>
		latest.test(row) && pane.includes("Sticky prompt enabled"));

	const reverse = /\x1b\[(?:\d+;)*7(?:;\d+)*m/u;
	const selectionRow = bottom.split("\n").findIndex((line) => line.includes("Latest fixture answer paragraph")) + 1;
	assert.ok(selectionRow > 1);
	mouse("fullscreen", `\x1b[<0;7;${selectionRow}M\x1b[<32;14;${selectionRow}M\x1b[<0;14;${selectionRow}m`);
	await paneUntil("fullscreen", "original transcript can still be selected under the bar", (row) => latest.test(row) &&
		reverse.test(capture("fullscreen", true).split("\n")[selectionRow - 1]));
	mouse("fullscreen", `\x1b[<0;18;${selectionRow}M\x1b[<0;18;${selectionRow}m`);

	keys("fullscreen", "PageUp");
	await paneUntil("fullscreen", "PageUp within latest answer", (row, pane) => latest.test(row) && !pane.includes("Latest fixture answer complete."));
	keys("fullscreen", "PageDown");
	await paneUntil("fullscreen", "PageDown returns to latest answer", (row, pane) => latest.test(row) && pane.includes("Latest fixture answer complete."));
	mouse("fullscreen", "\x1b[<72;10;10M"); // Alt-wheel up; same SGR input that tmux forwards on a real wheel.
	await paneUntil("fullscreen", "wheel moves the viewport", (row, pane) => latest.test(row) && !pane.includes("Latest fixture answer complete."));
	assert.match(await jumpBackTo(latestStart), /Keep the reply gentle and brief\./u);
	shot("5-after-jump");
	scrollRow("up");
	await paneUntil("fullscreen", "the second prompt pins above the fully visible latest prompt", (row, pane) => {
		const lines = pane.split("\n");
		return second.test(row) && latestStart.test(lines[1]) && pane.includes("Keep the reply gentle and brief.");
	});
	shot("2-middle");
	assert.doesNotMatch(capture("fullscreen"), /Tool fixture row 9\b/u);
	keys("fullscreen", "C-o");
	await paneUntil("fullscreen", "tool expansion leaves the correct prompt pinned", (row, pane) => second.test(row) && pane.includes("Tool fixture row 9"));
	keys("fullscreen", "C-o");
	await paneUntil("fullscreen", "tool collapse leaves the correct prompt pinned", (row, pane) => second.test(row) && !pane.includes("Tool fixture row 9"));

	keys("fullscreen", "C-Down");
	await paneUntil("fullscreen", "Ctrl+Down lands on the latest prompt without a bar", (row, pane) =>
		latestStart.test(row) && pane.includes("Keep the reply gentle and brief."));
	assert.match(await jumpBackTo(secondStart), /Include one small example\./u);
	scrollRow("down");
	await paneUntil("fullscreen", "one row past the second prompt start pins that same prompt", (row, pane) =>
		second.test(row) && !pane.includes("Include one small example."));
	keys("fullscreen", "C-f");
	keys("fullscreen", "-l", "Include one small example.");
	await paneUntil("fullscreen", "the selected match on the covered row stays visible", (row, pane) =>
		row.includes("Include one small example.") && pane.includes("1/1") && reverse.test(capture("fullscreen", true).split("\n")[0]));
	keys("fullscreen", "Escape");
	await paneUntil("fullscreen", "the bar returns after closing search", (row) => second.test(row));

	keys("fullscreen", "C-Home");
	await paneUntil("fullscreen", "no pinned prompt above the first", (row, pane) => !row.startsWith("> ") && pane.includes("FIRST: name a quiet forest"));
	shot("3-top");
	mouse("fullscreen", "\x1b[<0;86;1M\x1b[<32;86;22M\x1b[<0;86;22m");
	await paneUntil("fullscreen", "scrollbar drag moves down to the newest prompt", (row) => latest.test(row));

	keys("fullscreen", "C-f");
	keys("fullscreen", "-l", "Second fixture answer paragraph 28");
	await paneUntil("fullscreen", "search navigates within the earlier answer", (row, pane) => second.test(row) && pane.includes("1/1"));
	keys("fullscreen", "Escape");
	keys("fullscreen", "C-End");
	await paneUntil("fullscreen", "latest prompt after search", (row) => latest.test(row));

	tmux("resize-window", "-t", "fullscreen:0", "-x", "40", "-y", "27");
	await paneUntil("fullscreen", "40 columns retains image count, age and ellipsis", (row) => latest.test(row) && row.includes("…"));
	shot("4-narrow");
	assert.match(await jumpBackTo(latestStart), /Keep the reply gentle and brief\./u);
	command("fullscreen", "/new");
	await paneUntil("fullscreen", "new session has no stale prompt", (row, pane) => !row.startsWith("> ") && pane.includes("New session started"));
	tmux("resize-window", "-t", "fullscreen:0", "-x", "86", "-y", "27");
	command("fullscreen", "/resume");
	await paneUntil("fullscreen", "resume picker lists the fixture", (_row, pane) => pane.includes("Resume Session") && pane.includes("FIRST: name a quiet forest"));
	keys("fullscreen", "Enter");
	await paneUntil("fullscreen", "resumed session restores its latest prompt", (row, pane) => latest.test(row) && pane.includes("Resumed session"));
	command("fullscreen", "/tree");
	await paneUntil("fullscreen", "tree selector opened", (_row, pane) => pane.includes("Session Tree"));
	keys("fullscreen", "C-u"); // Only user messages; the latest one is nearest the current branch tip.
	await paneUntil("fullscreen", "tree selected the third prompt", (_row, pane) => /›.*user: LATEST: 界/u.test(pane));
	keys("fullscreen", "Enter");
	await paneUntil("fullscreen", "tree navigation now pins the second prompt", (row, pane) => second.test(row) && pane.includes("Navigated to selected point"));
	keys("fullscreen", "C-c"); // Clear the user text loaded by /tree, without submitting it.
	command("fullscreen", "/fork");
	await paneUntil("fullscreen", "fork chooser opened", (_row, pane) => pane.includes("Fork from Message"));
	keys("fullscreen", "Up");
	await paneUntil("fullscreen", "fork chooser selected the second prompt", (_row, pane) => pane.includes("› SECOND:"));
	keys("fullscreen", "Enter");
	await paneUntil("fullscreen", "fork before the second prompt now pins the first", (row, pane) => first.test(row) && pane.includes("Forked to new session"));

	const compacted = join(scratch, "compacted.jsonl");
	const base = readFileSync(session, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
	const [header, , , secondPrompt] = base;
	header.id = "sticky-prompt-compacted";
	base.push({ type: "compaction", id: "c04fac7a", parentId: base.at(-1).id, timestamp: new Date().toISOString(),
		firstKeptEntryId: secondPrompt.id, summary: "The first exchange was summarised.", tokensBefore: 12_000 });
	writeFileSync(compacted, base.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ ...settings, fullscreenScrollbar: "hidden" }));
	start("fullscreen", "compacted", compacted);
	await paneUntil("compacted", "compacted session pins the latest retained prompt", (row) => latest.test(row) && row.includes("…"));
	const long = shot("6-long-prompt", "compacted").split("\n")[0];
	assert.match(long, /\x1b\[48;2;48;48;48m/);
	assert.match(long, /…[^\n]*\[2 images\] +\d+m(?:\x1b\[49m)?$/u);
	assert.doesNotMatch(long.replace(/\x1b\[49m$/, ""), /\x1b\[(?:0|49)m/u, "the bar background must not reset at the cut");
	keys("compacted", "C-Home");
	await paneUntil("compacted", "compacted transcript has no older prompt above its summary", (row, pane) =>
		!row.startsWith("> ") && pane.includes("Session context compacted.") && !pane.includes("FIRST:"));

	start("regular");
	await paneUntil("regular", "regular mode has no pinned row", (_row, pane) => pane.includes("Latest fixture answer complete."));
	assert.doesNotMatch(capture("regular"), /^> (?:FIRST|SECOND|LATEST):/mu);
	command("regular", "/sticky-prompt");
	await paneUntil("regular", "regular mode describes the fullscreen-only toggle", (_row, pane) =>
		pane.includes("Sticky prompt disabled (only shown in fullscreen mode)"));
} finally {
	spawnSync("tmux", ["-L", socket, "-f", tmuxConf, "kill-server"], { cwd, env, stdio: "ignore" });
	rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
console.log(`PASS: Pi ${version} fullscreen (prompt jumps, wheel, scrollbar, search, selection, tools, resize, colour, toggle, /new, /resume, /tree, fork, compacted replay) and regular mode`);
