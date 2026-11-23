/**
 * Plan checklist (SPEC Phase 3): the `todo_write` tool, its state, and the Plan widget lines.
 *
 * The model replaces the whole list on every call. The list lives in the tool result `details`, so it is
 * rebuilt from the current session branch on `session_start` (startup, resume, reload, fork) and
 * `session_tree` (branch navigation), like Pi's examples/extensions/todo.ts. Pi supplies `@earendil-works/pi-ai`
 * and `typebox` to extensions at runtime; tsconfig.json maps them to the installed copies for type checking.
 */
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";

export const TODO_TOOL_NAME = "todo_write";

export type PlanStatus = "pending" | "in_progress" | "completed";

export interface PlanItem {
	content: string;
	status: PlanStatus;
}

export interface PlanDetails {
	todos: PlanItem[];
}

const STATUSES = ["pending", "in_progress", "completed"] as const;

const TodoWriteParams = Type.Object({
	todos: Type.Array(
		Type.Object({
			content: Type.String({ description: "Imperative description of the step" }),
			status: StringEnum(STATUSES, { description: "pending, in_progress or completed" }),
		}),
		{ description: "The complete plan. Replaces the previous list; send [] to clear it." },
	),
});

/** Keep only well-formed items; anything else in a stored or supplied list is dropped. */
export function normalizePlan(value: unknown): PlanItem[] {
	if (!Array.isArray(value)) return [];
	const items: PlanItem[] = [];
	for (const raw of value) {
		const item = raw as { content?: unknown; status?: unknown } | null;
		if (!item || typeof item.content !== "string" || !item.content.trim()) continue;
		const status = STATUSES.includes(item.status as PlanStatus) ? (item.status as PlanStatus) : "pending";
		items.push({ content: item.content.replace(/\s+/g, " ").trim(), status });
	}
	return items;
}

export function planCounts(items: PlanItem[]): { done: number; total: number; current: PlanItem | undefined } {
	return {
		done: items.filter((item) => item.status === "completed").length,
		total: items.length,
		current: items.find((item) => item.status === "in_progress"),
	};
}

/** One-line summary used by the tool result text and the transcript row. */
export function planSummary(items: PlanItem[]): string {
	if (items.length === 0) return "cleared";
	const { done, total, current } = planCounts(items);
	return `${done}/${total} done${current ? ` · now: ${current.content}` : ""}`;
}

interface BranchEntry {
	type?: string;
	message?: { role?: string; toolName?: string; details?: unknown; isError?: boolean };
}

/** The latest todo_write list on a session branch (root to leaf), or [] when there is none. */
export function planFromBranch(entries: readonly BranchEntry[]): PlanItem[] {
	let items: PlanItem[] = [];
	for (const entry of entries) {
		if (entry?.type !== "message") continue;
		const message = entry.message;
		if (message?.role !== "toolResult" || message.toolName !== TODO_TOOL_NAME || message.isError) continue;
		const details = message.details as PlanDetails | undefined;
		if (details && Array.isArray(details.todos)) items = normalizePlan(details.todos);
	}
	return items;
}

/** Widget rows for items before `│ … +N more`; the full list stays behind Ctrl+O on the `Plan updated` row. */
export const PLAN_MAX_ITEM_ROWS = 8;

/** Items to show: all when they fit, else a window around the in-progress (or first open) item. */
export function planWindow(items: PlanItem[], maxRows = PLAN_MAX_ITEM_ROWS): { shown: PlanItem[]; hidden: number } {
	if (items.length <= maxRows) return { shown: items, hidden: 0 };
	const rows = Math.max(1, maxRows - 1);
	const current = items.findIndex((item) => item.status === "in_progress");
	const open = items.findIndex((item) => item.status !== "completed");
	const anchor = current >= 0 ? current : open >= 0 ? open : items.length - 1;
	// Keep one finished item above the current one for context, when there is one.
	const start = Math.max(0, Math.min(anchor - 1, items.length - rows));
	return { shown: items.slice(start, start + rows), hidden: items.length - rows };
}

/** `Plan · done/total` then one `│ <glyph> <text>` row per item, each cut to the width. Empty plan: no lines. */
export function renderPlanLines(items: PlanItem[], theme: Theme, width: number, pad = 1, maxRows = PLAN_MAX_ITEM_ROWS): string[] {
	if (items.length === 0 || width <= 0) return [];
	const { done, total } = planCounts(items);
	const indent = " ".repeat(pad);
	const fit = (line: string) => truncateToWidth(line, width, "…");
	const lines = [fit(`${indent}${theme.fg("muted", `Plan · ${done}/${total}`)}`)];
	const bar = theme.fg("dim", "│");
	const { shown, hidden } = planWindow(items, maxRows);
	for (const item of shown) {
		let row: string;
		if (item.status === "completed") {
			row = `${theme.fg("toolOutput", "✓")} ${theme.fg("toolOutput", theme.strikethrough(item.content))}`;
		} else if (item.status === "in_progress") {
			row = theme.bold(`${theme.fg("text", "●")} ${theme.fg("text", item.content)}`);
		} else {
			row = `${theme.fg("toolOutput", "○")} ${theme.fg("toolOutput", item.content)}`;
		}
		lines.push(fit(`${indent}${bar} ${row}`));
	}
	if (hidden > 0) lines.push(fit(`${indent}${bar} ${theme.fg("toolOutput", `… +${hidden} more`)}`));
	return lines;
}

const PROMPT_GUIDELINES = [
	"Use todo_write to plan and track tasks with 3 or more distinct steps; skip it for simple one- or two-step requests.",
	"Each todo_write call replaces the whole list: send every item with its current status.",
	"Keep exactly one item in_progress while you work, and mark an item completed as soon as it is done, before starting the next.",
	"When the work is finished, mark the last item completed; remove abandoned items, or send an empty list to clear the plan.",
];

export interface PlanStore {
	get(): PlanItem[];
	set(items: PlanItem[]): void;
}

export function registerTodoWriteTool(pi: ExtensionAPI, store: PlanStore): void {
	pi.registerTool({
		name: TODO_TOOL_NAME,
		label: "Plan",
		description:
			"Create or update the visible task plan. Send the complete list each time: items with content and status " +
			"(pending, in_progress, completed). The list replaces the previous one; an empty list clears it.",
		promptSnippet: "Track multi-step work as a visible plan (whole list each call, one item in_progress)",
		promptGuidelines: PROMPT_GUIDELINES,
		parameters: TodoWriteParams,
		// Calls replace the whole list, so two calls in one batch must apply in order.
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			const items = normalizePlan((params as { todos?: unknown }).todos);
			store.set(items);
			const { done, total, current } = planCounts(items);
			const inProgress = items.filter((item) => item.status === "in_progress").length;
			const lines = [
				items.length === 0 ? "Plan cleared." : `Plan updated: ${done}/${total} completed.`,
				...items.map((item) => `[${item.status === "completed" ? "x" : item.status === "in_progress" ? "~" : " "}] ${item.content}`),
			];
			if (items.length > 0 && done < total && inProgress !== 1) {
				lines.push(`Note: ${inProgress} items are in_progress; keep exactly one in_progress.`);
			}
			if (current) lines.push(`Now: ${current.content}`);
			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details: { todos: items } satisfies PlanDetails,
			};
		},
	});
}
