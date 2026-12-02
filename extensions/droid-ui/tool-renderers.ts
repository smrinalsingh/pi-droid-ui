/**
 * Droid-style tool rows: `<Verb> <main argument>` in bold orange, results behind `↳ ` in grey, no background.
 *
 * Every row uses `renderShell: "self"` so Pi's tool Box (background band plus vertical padding) is not drawn;
 * ToolExecutionComponent then prints one blank line before the row, which gives Droid's single blank line
 * between blocks. Rows apply Pi's outputPad themselves.
 */
import {
	formatReadLineRange,
	getLanguageFromPath,
	highlightCode,
	renderDiff,
	type Theme,
	type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	replaceControlCharacters,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { homedir } from "node:os";
import {
	COLLAPSED_OUTPUT_LINES,
	fitLine,
	formatKeyLabel,
	gutterPad,
	headerColumn,
	RESULT_ARROW,
	RESULT_ARROW_OFFSET,
	RESULT_TEXT_OFFSET,
} from "./layout";
import { normalizePlan, planSummary, TODO_TOOL_NAME } from "./plan";

type RenderCall = NonNullable<ToolRenderers["renderCall"]>;
type RenderResult = NonNullable<ToolRenderers["renderResult"]>;
type RenderContext = Parameters<RenderCall>[2];
type ToolResult = Parameters<RenderResult>[0];
type Args = Record<string, unknown>;

/** pi-subagents rows keep their own renderers (live run progress, nested transcripts). */
const PASS_THROUGH_TOOLS = /^(shell_job|send_file|subagent(_.*)?|contact_supervisor|bg_wait|watchdog_.*|structured_output)$/;

const VERBS: Record<string, string> = {
	bash: "Execute",
	powershell: "Execute",
	read: "Read",
	edit: "Edit",
	write: "Create",
	grep: "Grep",
	find: "Glob",
	ls: "LS",
	web_search: "WebSearch",
	fetch_content: "FetchUrl",
};

/** A component whose lines come from a builder, cached per width, never wider than the width. */
export class LineBlock implements Component {
	private build: (width: number) => string[];
	private fallback: string;
	private cacheWidth: number | undefined;
	private cacheLines: string[] | undefined;

	constructor(build: (width: number) => string[], fallback = "") {
		this.build = build;
		this.fallback = fallback;
	}

	setBuild(build: (width: number) => string[], fallback = this.fallback): void {
		this.build = build;
		this.fallback = fallback;
		this.invalidate();
	}

	render(width: number): string[] {
		if (this.cacheLines && this.cacheWidth === width) return this.cacheLines;
		let lines: string[];
		try {
			lines = this.build(width).map((line) => fitLine(line, width));
		} catch {
			// A failing row stays visible as plain text instead of vanishing (Pi hides rows with no lines).
			lines = this.fallback ? [fitLine(this.fallback, width)] : [];
		}
		this.cacheWidth = width;
		this.cacheLines = lines;
		return lines;
	}

	invalidate(): void {
		this.cacheWidth = undefined;
		this.cacheLines = undefined;
	}
}

export function lineBlock(last: Component | undefined, build: (width: number) => string[], fallback = ""): LineBlock {
	if (last instanceof LineBlock) {
		last.setBuild(build, fallback);
		return last;
	}
	return new LineBlock(build, fallback);
}

export function verbFor(toolName: string): string {
	if (VERBS[toolName]) return VERBS[toolName];
	if (isMcpProxyTool(toolName)) return "MCP";
	return pascalCase(toolName);
}

export function pascalCase(name: string): string {
	const parts = name.split(/[^A-Za-z0-9]+/).filter(Boolean);
	if (parts.length === 0) return name || "Tool";
	return parts.map((part) => part[0]!.toUpperCase() + part.slice(1)).join("");
}

function isMcpProxyTool(toolName: string): boolean {
	return toolName === "mcp" || toolName.startsWith("mcp__");
}

export function str(value: unknown): string {
	return typeof value === "string" ? value : "";
}

export function oneLine(text: string): string {
	return replaceControlCharacters(text.replace(/\r?\n/g, " ")).replace(/\s+/g, " ").trim();
}

const HOME = (() => {
	try {
		return homedir().replace(/\\/g, "/");
	} catch {
		return "";
	}
})();

export function displayPath(raw: unknown): string {
	const path = oneLine(str(raw));
	if (!path) return "";
	const normalized = path.replace(/\\/g, "/");
	const underHome =
		HOME &&
		normalized.toLowerCase().startsWith(HOME.toLowerCase()) &&
		(normalized.length === HOME.length || normalized[HOME.length] === "/");
	if (underHome) {
		const rest = path.slice(HOME.length);
		return `~${rest}`;
	}
	return path;
}

function compactValue(value: unknown): string {
	if (typeof value === "string") return oneLine(value);
	if (value === undefined) return "";
	try {
		return oneLine(JSON.stringify(value) ?? String(value));
	} catch {
		return String(value);
	}
}

/** `key: value, key: value` for generic tool headers. */
export function argsSummary(args: unknown): string {
	if (args == null) return "";
	if (typeof args !== "object" || Array.isArray(args)) return compactValue(args);
	return Object.entries(args as Args)
		.filter(([, value]) => value !== undefined && value !== null && value !== "")
		.map(([key, value]) => `${key}: ${compactValue(value)}`)
		.join(", ");
}

/** Text output of a tool result, without ANSI, CR or control characters. */
export function resultText(result: ToolResult | undefined): string {
	const content = Array.isArray(result?.content) ? result!.content : [];
	const parts: string[] = [];
	for (const block of content as Array<{ type?: string; text?: string; mimeType?: string }>) {
		if (block?.type === "text") parts.push(block.text ?? "");
		else if (block?.type === "image") parts.push(`[image: ${block.mimeType ?? "unknown"}]`);
	}
	return parts
		.join("\n")
		.split("\n")
		.map((line) => replaceControlCharacters(stripTerminalSequences(line).replace(/\r/g, "").replace(/\t/g, "   ")))
		.join("\n");
}

function hasImage(result: ToolResult | undefined): boolean {
	return Array.isArray(result?.content) && result!.content.some((block: { type?: string }) => block?.type === "image");
}

/** Split text into lines, dropping leading and trailing blank lines. */
export function outputLines(text: string): string[] {
	const lines = text.split("\n");
	while (lines.length > 0 && !lines[0]!.trim()) lines.shift();
	while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop();
	return lines;
}

interface OutputBlockOptions {
	theme: Theme;
	pad: number;
	width: number;
	expanded: boolean;
	keyLabel: string;
	/** Already styled lines. */
	lines: string[];
	/** Colour of `↳` (grey, or red for errors). */
	arrowColor: "toolOutput" | "error";
	/** Put `↳ ` on the first line (false when the header already carried it, as for Grep). */
	arrow?: boolean;
	maxCollapsed?: number;
	/** Wording of the hidden-line hint: `... N more, Ctrl+O to view`. */
	hiddenNoun?: (hidden: number) => string;
}

/**
 * `↳ first line` at the arrow column, further lines at the output column. Collapsed: at most
 * `maxCollapsed` lines, each cut to the width, then a grey `... N more, Ctrl+O to view`. Expanded: every
 * line, wrapped with a hanging indent.
 */
export function renderOutputBlock(options: OutputBlockOptions): string[] {
	const { theme, pad, width, expanded, keyLabel } = options;
	const arrowCol = headerColumn(pad) + RESULT_ARROW_OFFSET;
	const textCol = headerColumn(pad) + RESULT_TEXT_OFFSET;
	const available = Math.max(1, width - textCol);
	const max = options.maxCollapsed ?? COLLAPSED_OUTPUT_LINES;
	let lines = options.lines;
	let hidden = 0;
	if (!expanded && lines.length > max) {
		hidden = lines.length - max;
		lines = lines.slice(0, max);
	}
	const out: string[] = [];
	let arrowPending = options.arrow !== false;
	for (const line of lines) {
		const segments = expanded ? wrapTextWithAnsi(line, available) : [truncateToWidth(line, available, "…")];
		if (segments.length === 0) segments.push("");
		for (const segment of segments) {
			if (arrowPending) {
				out.push(`${" ".repeat(arrowCol)}${theme.fg(options.arrowColor, RESULT_ARROW)} ${segment}`);
				arrowPending = false;
			} else {
				out.push(`${" ".repeat(textCol)}${segment}`);
			}
		}
	}
	if (hidden > 0) {
		const noun = options.hiddenNoun?.(hidden) ?? `${hidden} more`;
		out.push(" ".repeat(arrowCol) + theme.fg("toolOutput", `... ${noun}, ${keyLabel} to view`));
	}
	return out;
}

function keyLabelFor(context: RenderContext | undefined): string {
	try {
		return formatKeyLabel(context?.keyText?.("app.tools.expand"));
	} catch {
		return "Ctrl+O";
	}
}

function grey(theme: Theme, lines: string[]): string[] {
	return lines.map((line) => theme.fg("toolOutput", line));
}

function red(theme: Theme, lines: string[]): string[] {
	return lines.map((line) => theme.fg("error", line));
}

/** Header line: `<pad+3 spaces><Verb> <rest>`, the verb bold orange. */
export function headerLine(theme: Theme, pad: number, verb: string, rest: string): string {
	const title = theme.bold(theme.fg("toolTitle", verb));
	return `${" ".repeat(headerColumn(pad))}${title}${rest ? ` ${rest}` : ""}`;
}

export function cutHeader(line: string, width: number): string {
	return visibleWidth(line) > width ? truncateToWidth(line, width, "…") : line;
}

// ---------------------------------------------------------------------------------------------------------
// Headers
// ---------------------------------------------------------------------------------------------------------

interface HighlightCache {
	key: string;
	lines: string[];
}

function highlightCached(state: { droidHighlight?: HighlightCache } | undefined, theme: Theme, code: string, lang: string): string[] {
	let themeKey = "";
	try {
		themeKey = theme.getFgAnsi("syntaxString") + theme.getFgAnsi("syntaxType");
	} catch {
		themeKey = "";
	}
	const key = `${lang}\u0000${themeKey}\u0000${code}`;
	if (state?.droidHighlight?.key === key) return state.droidHighlight.lines;
	let lines: string[];
	try {
		lines = highlightCode(code, lang);
	} catch {
		lines = code.split("\n");
	}
	if (state) state.droidHighlight = { key, lines };
	return lines;
}

function executeHeader(toolName: string, args: Args, theme: Theme, context: RenderContext, pad: number, width: number): string[] {
	const command = str(args?.command).replace(/\r/g, "").replace(/\t/g, "   ");
	const verb = "Execute";
	if (!command.trim()) return [cutHeader(headerLine(theme, pad, verb, theme.fg("toolOutput", "…")), width)];
	const lang = toolName === "powershell" ? "powershell" : "bash";
	const highlighted = highlightCached(context?.state, theme, command, lang);
	if (!context?.expanded) {
		const joined = highlighted.filter((line) => stripTerminalSequences(line).trim()).join(theme.fg("dim", " ⏎ "));
		return [cutHeader(headerLine(theme, pad, verb, joined), width)];
	}
	// Expanded: the whole command, wrapped under its first character.
	const commandCol = headerColumn(pad) + visibleWidth(verb) + 1;
	const available = Math.max(1, width - commandCol);
	const out: string[] = [];
	for (const line of highlighted) {
		for (const segment of wrapTextWithAnsi(line, available)) {
			out.push(out.length === 0 ? headerLine(theme, pad, verb, segment) : " ".repeat(commandCol) + segment);
		}
	}
	return out.length > 0 ? out : [headerLine(theme, pad, verb, "")];
}

function pathHeader(verb: string, args: Args, theme: Theme, pad: number, width: number, suffix = ""): string[] {
	const path = displayPath(args?.path ?? args?.file_path);
	return [cutHeader(headerLine(theme, pad, verb, `${path || theme.fg("toolOutput", "…")}${suffix}`), width)];
}

function readHeader(args: Args, theme: Theme, pad: number, width: number): string[] {
	let range = "";
	try {
		range = formatReadLineRange(args?.offset as number | undefined, args?.limit as number | undefined);
	} catch {
		range = "";
	}
	return pathHeader("Read", args, theme, pad, width, range ? theme.fg("toolOutput", range) : "");
}

function grepQueryLine(args: Args, theme: Theme, pad: number): string {
	const pattern = oneLine(str(args?.pattern));
	const path = displayPath(args?.path) || ".";
	const glob = oneLine(str(args?.glob));
	const text = `"${pattern}" in ${path}${glob ? ` (${glob})` : ""}`;
	const arrowCol = headerColumn(pad) + RESULT_ARROW_OFFSET;
	return `${" ".repeat(arrowCol)}${theme.fg("toolOutput", `${RESULT_ARROW} ${text}`)}`;
}

function grepHeader(args: Args, theme: Theme, pad: number, width: number): string[] {
	return [
		cutHeader(headerLine(theme, pad, "Grep", theme.fg("muted", "1 search")), width),
		cutHeader(grepQueryLine(args, theme, pad), width),
	];
}

function globHeader(args: Args, theme: Theme, pad: number, width: number): string[] {
	const pattern = oneLine(str(args?.pattern));
	const path = displayPath(args?.path);
	const where = path && path !== "." ? theme.fg("toolOutput", ` in ${path}`) : "";
	return [cutHeader(headerLine(theme, pad, "Glob", `${pattern || theme.fg("toolOutput", "…")}${where}`), width)];
}

function lsHeader(args: Args, theme: Theme, pad: number, width: number): string[] {
	return [cutHeader(headerLine(theme, pad, "LS", displayPath(args?.path) || "."), width)];
}

function listArg(single: unknown, many: unknown): string {
	if (typeof single === "string" && single.trim()) return oneLine(single);
	if (Array.isArray(many)) return many.filter((v) => typeof v === "string").map((v) => oneLine(v)).join(" | ");
	return "";
}

function webSearchHeader(args: Args, theme: Theme, pad: number, width: number): string[] {
	const query = listArg(args?.query, args?.queries);
	return [cutHeader(headerLine(theme, pad, "WebSearch", query || theme.fg("toolOutput", argsSummary(args))), width)];
}

function fetchHeader(args: Args, theme: Theme, pad: number, width: number): string[] {
	const url = listArg(args?.url, args?.urls);
	return [cutHeader(headerLine(theme, pad, "FetchUrl", url || theme.fg("toolOutput", argsSummary(args))), width)];
}

/** `MCP server/tool` plus a grey argument summary, for the `mcp` gateway and `mcp__<server>` proxies. */
export function mcpTarget(toolName: string, args: Args): { label: string; rest: string } {
	const proxyParts = toolName.startsWith("mcp__") ? toolName.slice(5).split("__") : [];
	const server = proxyParts.length > 0 ? proxyParts[0]! : oneLine(str(args?.server));
	// Deferred direct tools are named mcp__<server>__<tool>; the tool name is part of the tool's own name.
	const directTool = proxyParts.slice(1).join("__");
	if (directTool) return { label: `${server}/${directTool}`, rest: argsSummary(args) };
	const tool = oneLine(str(args?.tool));
	const callArgs = args?.args;
	const rest = typeof callArgs === "string" ? oneLine(callArgs) : argsSummary(callArgs);
	if (tool) return { label: server ? `${server}/${tool}` : tool, rest };
	if (toolName.startsWith("mcp__")) return { label: server, rest: argsSummary(args) };
	if (str(args?.search)) return { label: `search "${oneLine(str(args.search))}"`, rest: server ? `server: ${server}` : "" };
	if (str(args?.describe)) return { label: `describe ${oneLine(str(args.describe))}`, rest: server ? `server: ${server}` : "" };
	if (str(args?.connect)) return { label: `connect ${oneLine(str(args.connect))}`, rest: "" };
	if (str(args?.instructions)) return { label: `instructions ${oneLine(str(args.instructions))}`, rest: "" };
	if (str(args?.action)) {
		const target = oneLine(str(args?.url)) || server;
		return { label: `${oneLine(str(args.action))}${target ? ` ${target}` : ""}`, rest: "" };
	}
	return { label: server || "status", rest: "" };
}

function mcpHeader(toolName: string, args: Args, theme: Theme, pad: number, width: number): string[] {
	const { label, rest } = mcpTarget(toolName, args ?? {});
	return [cutHeader(headerLine(theme, pad, "MCP", `${label}${rest ? ` ${theme.fg("toolOutput", rest)}` : ""}`), width)];
}

function genericHeader(toolName: string, args: Args, theme: Theme, pad: number, width: number): string[] {
	const summary = argsSummary(args);
	return [cutHeader(headerLine(theme, pad, verbFor(toolName), summary ? theme.fg("toolOutput", summary) : ""), width)];
}

export function headerLines(toolName: string, args: Args, theme: Theme, context: RenderContext, width: number): string[] {
	const pad = gutterPad(context?.outputPad);
	switch (toolName) {
		case "bash":
		case "powershell":
			return executeHeader(toolName, args, theme, context, pad, width);
		case "read":
			return readHeader(args, theme, pad, width);
		case "edit":
			return pathHeader("Edit", args, theme, pad, width);
		case "write":
			return pathHeader("Create", args, theme, pad, width);
		case "grep":
			return grepHeader(args, theme, pad, width);
		case "find":
			return globHeader(args, theme, pad, width);
		case "ls":
			return lsHeader(args, theme, pad, width);
		case "web_search":
			return webSearchHeader(args, theme, pad, width);
		case "fetch_content":
			return fetchHeader(args, theme, pad, width);
		case TODO_TOOL_NAME:
			return planHeader(args, theme, pad, width);
		default:
			if (isMcpProxyTool(toolName)) return mcpHeader(toolName, args, theme, pad, width);
			return genericHeader(toolName, args, theme, pad, width);
	}
}

// ---------------------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------------------

interface ResultInput {
	toolName: string;
	result: ToolResult;
	theme: Theme;
	context: RenderContext;
	expanded: boolean;
	isPartial: boolean;
	width: number;
}

function blockOptions(input: ResultInput, lines: string[], arrowColor: "toolOutput" | "error" = "toolOutput") {
	return {
		theme: input.theme,
		pad: gutterPad(input.context?.outputPad),
		width: input.width,
		expanded: input.expanded,
		keyLabel: keyLabelFor(input.context),
		lines,
		arrowColor,
	} satisfies OutputBlockOptions;
}

function runningLines(input: ResultInput, tail: string[]): string[] {
	const { theme } = input;
	const pad = gutterPad(input.context?.outputPad);
	const arrowCol = headerColumn(pad) + RESULT_ARROW_OFFSET;
	const textCol = headerColumn(pad) + RESULT_TEXT_OFFSET;
	const available = Math.max(1, input.width - textCol);
	const out = [`${" ".repeat(arrowCol)}${theme.fg("dim", `${RESULT_ARROW} Running…`)}`];
	for (const line of tail.slice(-COLLAPSED_OUTPUT_LINES)) {
		out.push(" ".repeat(textCol) + theme.fg("toolOutput", truncateToWidth(line, available, "…")));
	}
	return out;
}

function errorLines(input: ResultInput): string[] {
	const lines = outputLines(resultText(input.result));
	return renderOutputBlock(blockOptions(input, red(input.theme, lines.length > 0 ? lines : ["Error"]), "error"));
}

/** Move Pi's trailing shell status (`Command exited with code 1`) to the top, the way Droid reports it. */
export function statusFirst(text: string): string[] {
	const lines = outputLines(text);
	const split = text.trimEnd().lastIndexOf("\n\n");
	if (split >= 0) {
		const tail = text.trimEnd().slice(split + 2);
		if (/^Command (exited|timed out|aborted|terminated)/.test(tail) && !tail.includes("\n")) {
			return [tail, ...outputLines(text.trimEnd().slice(0, split))];
		}
	}
	return lines;
}

function stripPiTruncationFooter(text: string, details: Record<string, unknown> | undefined): string {
	const fullOutputPath = typeof details?.fullOutputPath === "string" ? details.fullOutputPath : undefined;
	const trimmed = text.trimEnd();
	if (!fullOutputPath || !trimmed.endsWith("]")) return text;
	const footerStart = trimmed.lastIndexOf("\n\n[");
	if (footerStart !== -1 && trimmed.slice(footerStart).includes(fullOutputPath)) return trimmed.slice(0, footerStart);
	return text;
}

function executeResult(input: ResultInput): string[] {
	const details = (input.result?.details ?? undefined) as Record<string, unknown> | undefined;
	const text = stripPiTruncationFooter(resultText(input.result), details);
	if (input.isPartial) return runningLines(input, outputLines(text));
	if (input.context?.isError) {
		const lines = statusFirst(text);
		return renderOutputBlock(blockOptions(input, red(input.theme, lines.length > 0 ? lines : ["Error"]), "error"));
	}
	const lines = outputLines(text);
	const out = renderOutputBlock(blockOptions(input, grey(input.theme, lines.length > 0 ? lines : ["(no output)"])));
	const fullOutputPath = typeof details?.fullOutputPath === "string" ? details.fullOutputPath : undefined;
	if (input.expanded && fullOutputPath) {
		const textCol = headerColumn(gutterPad(input.context?.outputPad)) + RESULT_TEXT_OFFSET;
		out.push(" ".repeat(textCol) + input.theme.fg("muted", `[Full output: ${displayPath(fullOutputPath)}]`));
	}
	return out;
}

/** Pi's read tool appends `\n\n[Showing lines …]` or `[N more lines in file …]` to the file text. */
const READ_NOTICE = /\n\n(\[[^\n]*\])\s*$/;

export function splitReadText(text: string): { file: string; notice: string | undefined } {
	const match = READ_NOTICE.exec(text);
	if (!match) return { file: text, notice: undefined };
	return { file: text.slice(0, match.index), notice: match[1] };
}

function readResult(input: ResultInput): string[] {
	if (input.isPartial) return runningLines(input, []);
	if (input.context?.isError) return errorLines(input);
	const { theme } = input;
	const pad = gutterPad(input.context?.outputPad);
	const arrowCol = headerColumn(pad) + RESULT_ARROW_OFFSET;
	const textBlocks = Array.isArray(input.result?.content)
		? input.result.content.filter((block: { type?: string }) => block?.type === "text")
		: [];
	// Only the first text block is the file; later blocks (for example pi-lens notes) are shown in grey.
	const [fileBlock, ...otherBlocks] = textBlocks;
	const { file, notice } = splitReadText(resultText({ ...input.result, content: fileBlock ? [fileBlock] : [] }));
	const content = outputLines(file);
	const summary = hasImage(input.result) ? "Read image" : `Read ${content.length} line${content.length === 1 ? "" : "s"}`;
	const out = [`${" ".repeat(arrowCol)}${theme.fg("toolOutput", `${RESULT_ARROW} ${summary}`)}`];
	if (!input.expanded || hasImage(input.result)) return out;
	const readArgs = (input.context?.args ?? {}) as Args;
	const rawPath = str(readArgs.path ?? readArgs.file_path);
	const lang = rawPath ? getLanguageFromPath(rawPath) : undefined;
	const body = lang ? highlightCode(content.join("\n"), lang) : grey(theme, content);
	const extra = [
		...(notice ? [notice] : []),
		...outputLines(resultText({ ...input.result, content: otherBlocks })),
	];
	const all = [...body, ...grey(theme, extra)];
	return out.concat(renderOutputBlock({ ...blockOptions(input, all), arrow: false }));
}

/** Counts of added and removed lines in Pi's numbered diff (`+12 text`, `-12 text`). */
export function diffCounts(diff: string): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const line of diff.split("\n")) {
		if (/^\+\s*\d*\s/.test(line)) added++;
		else if (/^-\s*\d*\s/.test(line)) removed++;
	}
	return { added, removed };
}

/** Lines other extensions (for example pi-lens diagnostics) appended to a mutation result. */
function extraResultLines(input: ResultInput): string[] {
	return outputLines(resultText(input.result)).filter((line) => !/^Successfully (replaced|wrote)\b/.test(line.trim()));
}

function editResult(input: ResultInput): string[] {
	if (input.isPartial) return runningLines(input, []);
	if (input.context?.isError) return errorLines(input);
	const { theme } = input;
	const diff = (input.result?.details as { diff?: unknown } | undefined)?.diff;
	if (typeof diff !== "string" || !diff.trim()) {
		return renderOutputBlock(blockOptions(input, grey(theme, outputLines(resultText(input.result)))));
	}
	const pad = gutterPad(input.context?.outputPad);
	const arrowCol = headerColumn(pad) + RESULT_ARROW_OFFSET;
	const { added, removed } = diffCounts(diff);
	const summary =
		theme.fg("toolOutput", `${RESULT_ARROW} `) +
		theme.fg("toolDiffAdded", `+${added}`) +
		" " +
		theme.fg("toolDiffRemoved", `-${removed}`);
	let diffLines: string[];
	try {
		diffLines = renderDiff(diff).split("\n");
	} catch {
		diffLines = grey(theme, diff.split("\n"));
	}
	// The diff is the result itself, so it is shown in full in both states, as Pi does.
	const out = [" ".repeat(arrowCol) + summary];
	out.push(...renderOutputBlock({ ...blockOptions(input, diffLines), arrow: false, maxCollapsed: Number.POSITIVE_INFINITY }));
	const extra = extraResultLines(input);
	if (extra.length > 0) out.push(...renderOutputBlock({ ...blockOptions(input, grey(theme, extra)), arrow: false }));
	return out;
}

function writeResult(input: ResultInput): string[] {
	if (input.isPartial) return runningLines(input, []);
	if (input.context?.isError) return errorLines(input);
	const { theme } = input;
	const args = (input.context?.args ?? {}) as Args;
	const content = str(args.content).replace(/\r/g, "").replace(/\t/g, "   ");
	if (!content) return renderOutputBlock(blockOptions(input, grey(theme, outputLines(resultText(input.result)))));
	const rawPath = str(args.path ?? args.file_path);
	const lang = rawPath ? getLanguageFromPath(rawPath) : undefined;
	const lines = outputLines(content);
	let body: string[];
	try {
		body = lang ? highlightCached(input.context?.state, theme, lines.join("\n"), lang) : grey(theme, lines);
	} catch {
		body = grey(theme, lines);
	}
	const out = renderOutputBlock(blockOptions(input, body));
	const extra = extraResultLines(input);
	if (extra.length > 0) out.push(...renderOutputBlock({ ...blockOptions(input, grey(theme, extra)), arrow: false }));
	return out;
}

function grepResult(input: ResultInput): string[] {
	if (input.isPartial) return runningLines(input, []);
	const { theme } = input;
	const lines = outputLines(resultText(input.result));
	const color = input.context?.isError ? red : grey;
	if (lines.length === 0) return [];
	if (input.context?.isError || input.expanded || lines.length === 1) {
		return renderOutputBlock({ ...blockOptions(input, color(theme, lines), input.context?.isError ? "error" : "toolOutput"), arrow: false });
	}
	// Collapsed: Droid shows only the query; say how many result lines are behind Ctrl+O.
	return renderOutputBlock({
		...blockOptions(input, color(theme, lines)),
		arrow: false,
		maxCollapsed: 0,
		hiddenNoun: (hidden) => `${hidden} result line${hidden === 1 ? "" : "s"}`,
	});
}

function genericResult(input: ResultInput): string[] {
	if (input.isPartial) {
		return runningLines(input, outputLines(resultText(input.result)));
	}
	if (input.context?.isError) return errorLines(input);
	const lines = outputLines(resultText(input.result));
	if (lines.length === 0) return renderOutputBlock(blockOptions(input, grey(input.theme, ["Done"])));
	return renderOutputBlock(blockOptions(input, grey(input.theme, lines)));
}

export function resultLines(input: ResultInput): string[] {
	switch (input.toolName) {
		case "bash":
		case "powershell":
			return executeResult(input);
		case "read":
			return readResult(input);
		case "edit":
			return editResult(input);
		case "write":
			return writeResult(input);
		case "grep":
			return grepResult(input);
		case TODO_TOOL_NAME:
			return planResult(input);
		default:
			return genericResult(input);
	}
}

/** `Plan updated` row: the header carries the summary; expanded shows the list, collapsed only errors. */
function planHeader(args: Args, theme: Theme, pad: number, width: number): string[] {
	const items = normalizePlan(args?.todos);
	const summary = Array.isArray(args?.todos) ? planSummary(items) : "…";
	return [cutHeader(headerLine(theme, pad, "Plan updated", theme.fg("toolOutput", summary)), width)];
}

function planResult(input: ResultInput): string[] {
	if (input.isPartial) return [];
	if (input.context?.isError) return errorLines(input);
	if (!input.expanded) return [];
	const { theme } = input;
	const callArgs = (input.context?.args ?? {}) as Args;
	const items = normalizePlan((input.result?.details as { todos?: unknown } | undefined)?.todos ?? callArgs.todos);
	const lines = items.map((item) => {
		if (item.status === "completed") return theme.fg("toolOutput", `✓ ${theme.strikethrough(item.content)}`);
		if (item.status === "in_progress") return theme.bold(`● ${item.content}`);
		return theme.fg("toolOutput", `○ ${item.content}`);
	});
	return lines.length > 0 ? renderOutputBlock(blockOptions(input, lines)) : [];
}

// ---------------------------------------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------------------------------------

export function createDroidToolRenderers(toolName: string): ToolRenderers {
	const fallbackHeader = `    ${verbFor(toolName)}`;
	return {
		renderShell: "self",
		renderCall(args: Args, theme: Theme, context: RenderContext) {
			return lineBlock(context?.lastComponent, (width) => headerLines(toolName, args ?? {}, theme, context, width), fallbackHeader);
		},
		renderResult(result: ToolResult, options: { expanded: boolean; isPartial: boolean }, theme: Theme, context: RenderContext) {
			return lineBlock(
				context?.lastComponent,
				(width) =>
					resultLines({
						toolName,
						result,
						theme,
						context,
						expanded: options?.expanded ?? context?.expanded ?? false,
						isPartial: options?.isPartial ?? context?.isPartial ?? false,
						width,
					}),
				`     ${RESULT_ARROW} ${oneLine(outputLines(resultText(result))[0] ?? "")}`,
			);
		},
	} as ToolRenderers;
}

/**
 * Tool renderer resolver: every tool gets the Droid row except pi-subagents tools that bring their own
 * renderers. Falls back to whatever the next resolver or the tool itself would draw if building fails.
 */
export function resolveDroidToolRenderers(toolName: string, next: () => ToolRenderers | undefined): ToolRenderers | undefined {
	if (PASS_THROUGH_TOOLS.test(toolName)) {
		const base = next();
		if (base?.renderCall || base?.renderResult) return base;
	}
	try {
		return createDroidToolRenderers(toolName);
	} catch {
		return next();
	}
}
