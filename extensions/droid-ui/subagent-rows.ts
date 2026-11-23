/**
 * Droid rows for pi-subagents' `subagent` tool (addendum item 14).
 *
 * Collapsed (default): one header line and one `↳` line at the normal tool columns:
 *   Agent worker · Review the diff              Workflow 3 steps · scan → implement → review
 *    ↳ running in background · b2bae2f0          ↳ done · 1m 12s · $0.42        ↳ failed · timed out
 * Expanded (Ctrl+O): the header stays and pi-subagents' own result renderer takes over below it, indented
 * to the text column. The row uses `renderShell: "self"`, so there are no extra blank lines around it.
 */
import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { fitLine, gutterPad, headerColumn, RESULT_ARROW, RESULT_ARROW_OFFSET } from "./layout";
import { cutHeader, headerLine, lineBlock, oneLine, outputLines, resultText, str } from "./tool-renderers";

type RenderCall = NonNullable<ToolRenderers["renderCall"]>;
type RenderResult = NonNullable<ToolRenderers["renderResult"]>;
type RenderContext = Parameters<RenderCall>[2];
type ToolResult = Parameters<RenderResult>[0];
type Args = Record<string, unknown>;

interface SubagentResultRow {
	agent?: string;
	workflowKey?: string;
	exitCode?: number;
	error?: string;
	timedOut?: boolean;
	stopped?: boolean;
	interrupted?: boolean;
	usage?: { cost?: number };
	progress?: { durationMs?: number };
	progressSummary?: { durationMs?: number };
}

interface SubagentDetails {
	mode?: string;
	runId?: string;
	asyncId?: string;
	background?: boolean;
	results?: SubagentResultRow[];
	timedOut?: boolean;
	stopped?: boolean;
	chainAgents?: string[];
}

interface SubagentRowState {
	droidWorkflowKeys?: string[];
	droidExpandedResult?: Component;
}

const SHORT_TASK = 60;

function details(result: ToolResult | undefined): SubagentDetails {
	const value = result?.details;
	return value && typeof value === "object" ? (value as SubagentDetails) : {};
}

function rows(result: ToolResult | undefined): SubagentResultRow[] {
	const list = details(result).results;
	return Array.isArray(list) ? list.filter((row) => row && typeof row === "object") : [];
}

function shortId(id: unknown): string {
	return typeof id === "string" ? id.slice(0, 8) : "";
}

function shortText(text: string, max = SHORT_TASK): string {
	const line = oneLine(text.split("\n").find((part) => part.trim()) ?? "");
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function formatRunDuration(ms: number | undefined): string {
	if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
	const seconds = ms / 1000;
	if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
	const total = Math.round(seconds);
	const minutes = Math.floor(total / 60);
	if (minutes < 60) return `${minutes}m ${total % 60}s`;
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function names(list: unknown, field: "agent" | "key"): string[] {
	if (!Array.isArray(list)) return [];
	return list
		.map((item) => (typeof item === "string" ? item : item && typeof item === "object" ? str((item as Args)[field]) : ""))
		.filter(Boolean)
		.map((name) => oneLine(name));
}

/** `Agent <agent> · <label or task>` or `Workflow <n> steps · <keys>`. */
export function subagentHeader(args: Args, theme: Theme, context: RenderContext, width: number): string {
	const pad = gutterPad(context?.outputPad);
	const state = (context?.state ?? {}) as SubagentRowState;
	const grey = (text: string) => theme.fg("toolOutput", text);
	const action = str(args?.action);
	if (action) {
		const target = str(args?.agent) || shortId(args?.id);
		return cutHeader(headerLine(theme, pad, "Agent", `${action}${target ? grey(` · ${oneLine(target)}`) : ""}`), width);
	}
	const workflow = args?.workflow;
	if (workflow !== undefined && workflow !== false) {
		const keys = state.droidWorkflowKeys ?? [];
		const label = typeof workflow === "string" && workflow !== "true" ? oneLine(workflow) : "script";
		const rest = keys.length > 0 ? `${keys.length} step${keys.length === 1 ? "" : "s"} · ${keys.join(" → ")}` : label;
		return cutHeader(headerLine(theme, pad, "Workflow", grey(rest)), width);
	}
	const chain = names(args?.chain, "agent");
	if (chain.length > 0) {
		return cutHeader(headerLine(theme, pad, "Workflow", grey(`${chain.length} steps · ${chain.join(" → ")}`)), width);
	}
	const parallel = names(args?.tasks, "agent");
	if (parallel.length > 0) {
		return cutHeader(headerLine(theme, pad, "Workflow", grey(`${parallel.length} agents · ${parallel.join(", ")}`)), width);
	}
	const agent = oneLine(str(args?.agent)) || "agent";
	const label = str(args?.label) || str(args?.name) || shortText(str(args?.task));
	return cutHeader(headerLine(theme, pad, "Agent", `${agent}${label ? grey(` · ${oneLine(label)}`) : ""}`), width);
}

/** Why a finished run failed, or undefined when it did not. */
export function failureReason(result: ToolResult, isError: boolean): string | undefined {
	const d = details(result);
	const list = rows(result);
	const failedRow = list.find((row) => row.timedOut || row.error || (typeof row.exitCode === "number" && row.exitCode !== 0));
	if (!isError && !d.timedOut && !failedRow) return undefined;
	if (d.timedOut || failedRow?.timedOut) return "timed out";
	if (failedRow?.error) return shortText(failedRow.error, 80);
	const text = outputLines(resultText(result));
	return text.length > 0 ? shortText(text[0]!, 80) : "error";
}

function totalCost(list: SubagentResultRow[]): number {
	return list.reduce((sum, row) => sum + (typeof row.usage?.cost === "number" ? row.usage.cost : 0), 0);
}

function longestRow(list: SubagentResultRow[]): number | undefined {
	const durations = list
		.map((row) => row.progressSummary?.durationMs ?? row.progress?.durationMs)
		.filter((value): value is number => typeof value === "number");
	return durations.length > 0 ? Math.max(...durations) : undefined;
}

/** The single `↳` line of a collapsed row. */
export function subagentResultLine(result: ToolResult, theme: Theme, context: RenderContext, isPartial: boolean): string {
	const pad = gutterPad(context?.outputPad);
	const lead = " ".repeat(headerColumn(pad) + RESULT_ARROW_OFFSET);
	const grey = (text: string) => lead + theme.fg("toolOutput", `${RESULT_ARROW} ${text}`);
	const d = details(result);
	if (isPartial) return lead + theme.fg("dim", `${RESULT_ARROW} running…`);
	const reason = failureReason(result, context?.isError === true);
	if (reason) return lead + theme.fg("error", `${RESULT_ARROW} failed · ${reason}`);
	if (d.asyncId || d.background) return grey(`running in background · ${shortId(d.asyncId ?? d.runId)}`);
	if (d.stopped) return grey("stopped");
	const args = (context?.args ?? {}) as Args;
	if (d.mode === "management" || str(args.action)) {
		const first = outputLines(resultText(result))[0];
		return grey(first ? shortText(first, 200) : "done");
	}
	const list = rows(result);
	const duration = formatRunDuration(context?.durationMs ?? longestRow(list));
	const cost = totalCost(list);
	return grey(["done", duration, cost > 0 ? `$${cost.toFixed(2)}` : ""].filter(Boolean).join(" · "));
}

/** Shows another component's lines `indent` columns in, never wider than the width. */
class IndentedBlock implements Component {
	constructor(
		private readonly inner: Component,
		private readonly indent: number,
	) {}

	render(width: number): string[] {
		const available = width - this.indent;
		if (available < 10) return this.inner.render(width).map((line) => fitLine(line, width));
		return this.inner.render(available).map((line) => fitLine(" ".repeat(this.indent) + line, width));
	}

	invalidate(): void {
		this.inner.invalidate?.();
	}

	handleMouse(event: any): any {
		const inner = this.inner as { handleMouse?: (event: any) => any };
		if (typeof inner.handleMouse !== "function" || !event) return undefined;
		return inner.handleMouse({ ...event, x: Math.max(0, (event.x ?? 0) - this.indent), width: Math.max(1, (event.width ?? 1) - this.indent) });
	}
}

function rememberWorkflowKeys(result: ToolResult, state: SubagentRowState | undefined): void {
	if (!state) return;
	const d = details(result);
	const keys = [...new Set(rows(result).map((row) => str(row.workflowKey)).filter(Boolean))];
	const fallback = Array.isArray(d.chainAgents) ? d.chainAgents.filter((agent) => typeof agent === "string") : [];
	const found = keys.length > 0 ? keys : fallback;
	if (found.length > 0) state.droidWorkflowKeys = found.map((key) => oneLine(key));
}

/** Droid renderers for `subagent`; `base` is pi-subagents' own pair, used for the expanded view. */
export function createSubagentRenderers(base: ToolRenderers | undefined): ToolRenderers {
	return {
		renderShell: "self",
		renderCall(args: Args, theme: Theme, context: RenderContext) {
			return lineBlock(context?.lastComponent, (width) => [subagentHeader(args ?? {}, theme, context, width)], "    Agent");
		},
		renderResult(result: ToolResult, options: { expanded: boolean; isPartial: boolean }, theme: Theme, context: RenderContext) {
			const state = context?.state as SubagentRowState | undefined;
			try {
				rememberWorkflowKeys(result, state);
			} catch {
				// Header falls back to the workflow name.
			}
			const expanded = options?.expanded ?? context?.expanded ?? false;
			if (expanded && base?.renderResult) {
				try {
					const theirs = base.renderResult(result, options, theme, { ...context, lastComponent: state?.droidExpandedResult });
					if (state) state.droidExpandedResult = theirs;
					return new IndentedBlock(theirs, headerColumn(gutterPad(context?.outputPad)));
				} catch {
					// Fall back to the collapsed line below.
				}
			}
			const isPartial = options?.isPartial ?? context?.isPartial ?? false;
			return lineBlock(undefined, () => [subagentResultLine(result, theme, context, isPartial)], `     ${RESULT_ARROW} subagent result`);
		},
	} as ToolRenderers;
}
