/**
 * Droid status line, ported unchanged from ~/.pi/agent/extensions/droid-statusline.ts (which mirrors
 * ~/.factory/statusline.py):
 *
 *   Opus 5.5 (xhigh) · droid-anthropic | ███████░░░░░░░░ | ~394k/983k (1m) | 40% | $84.33 | 1h49m
 *
 * - model display name (without the "Claude " prefix) and, for reasoning models, the thinking level
 * - the provider id the model runs on (droid-ui addition; the first thing dropped when the line is too wide)
 * - context bar + used/compaction-limit (full window in parentheses)
 * - percent of the compaction limit
 * - real accumulated session cost from Pi's usage records
 * - session age (since the session file was created)
 */
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { type Badge, renderBadge } from "./badges";

// Same raw ANSI colours as the Droid script.
const B = "\x1b[34m"; // blue   - model
const G = "\x1b[32m"; // green  - bar filled
const DG = "\x1b[2;32m"; // dim green - bar empty
const W = "\x1b[37m"; // white  - numbers
const Y = "\x1b[33m"; // yellow - cost
const P = "\x1b[90m"; // grey   - provider
const R = "\x1b[0m";

const BAR_WIDTH = 15;
const DEFAULT_RESERVE_TOKENS = 16384; // Pi's default compaction.reserveTokens

function fmt(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
	if (n >= 1000) return `${Math.floor(n / 1000)}k`;
	return String(n);
}

function fmtMax(n: number): string {
	if (n >= 1_000_000) return `${Math.floor(n / 1_000_000)}m`;
	if (n >= 1000) return `${Math.floor(n / 1000)}k`;
	return String(n);
}

function fmtDuration(ms: number): string {
	const totalMin = Math.max(0, Math.floor(ms / 60_000));
	const h = Math.floor(totalMin / 60);
	const m = totalMin % 60;
	return h > 0 ? `${h}h${String(m).padStart(2, "0")}m` : `${m}m`;
}

export function sanitizeStatus(text: string): string {
	return text.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

export interface StatusLineStats {
	key: string;
	modelName: string;
	/** Provider id of the current model (as in /model and settings.json), or "" when unknown. */
	provider: string;
	tokens: number | null;
	window: number;
	limit: number;
	cost: number;
	startedAt: number | undefined;
}

function compactionLimit(pi: ExtensionAPI, ctx: ExtensionContext, window: number): number {
	const compaction: any = (pi.getSettings() as any)?.compaction ?? {};
	if (compaction.enabled === false) return window;
	const modelKey = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "";
	const reserve =
		compaction.modelOverrides?.[modelKey]?.reserveTokens ?? compaction.reserveTokens ?? DEFAULT_RESERVE_TOKENS;
	return Math.max(1, window - reserve);
}

export function computeStatusLineStats(pi: ExtensionAPI, ctx: ExtensionContext, cached: StatusLineStats | undefined): StatusLineStats {
	const sm = ctx.sessionManager;
	const key = `${sm.getSessionId()}|${sm.getLeafId()}|${ctx.model?.provider}/${ctx.model?.id}`;
	if (cached && cached.key === key) return cached;

	let cost = 0;
	for (const e of sm.getEntries() as any[]) {
		if (e.type === "usage") cost += e.usage?.cost?.total ?? 0;
		else if (e.type === "message" && (e.message?.role === "assistant" || e.message?.role === "toolResult"))
			cost += e.message.usage?.cost?.total ?? 0;
		else if ((e.type === "branch_summary" || e.type === "compaction") && e.usage) cost += e.usage.cost?.total ?? 0;
	}

	const usage = ctx.getContextUsage();
	const window = usage?.contextWindow ?? ctx.model?.contextWindow ?? 200_000;
	const headerTs = sm.getHeader()?.timestamp;
	const startedAt = headerTs ? Date.parse(headerTs) : undefined;

	return {
		key,
		modelName: (ctx.model?.name ?? ctx.model?.id ?? "?").replace(/^Claude\s+/i, ""),
		provider: typeof ctx.model?.provider === "string" ? sanitizeStatus(ctx.model.provider) : "",
		tokens: usage?.tokens ?? null,
		window,
		limit: compactionLimit(pi, ctx, window),
		cost,
		startedAt: Number.isFinite(startedAt) ? startedAt : undefined,
	};
}

/**
 * The status line itself, cut to the width (same segments, colours and maths as droid-statusline.ts).
 * `thinking` (the reasoning level) follows the model name in brackets: `Opus 5.5 (xhigh)`, then the provider
 * in grey. When the full line does not fit, the provider is left out first so cost and age stay visible.
 */
export function renderStatusLine(s: StatusLineStats, width: number, now = Date.now(), thinking?: string): string {
	const ratio = s.tokens === null ? 0 : Math.min(s.tokens / s.limit, 1);
	let filled = Math.round(BAR_WIDTH * ratio);
	if ((s.tokens ?? 0) >= 20_000 && filled === 0) filled = 1;
	const bar = `${G}${"\u2588".repeat(filled)}${DG}${"\u2591".repeat(BAR_WIDTH - filled)}${R}`;

	const limitStr = s.limit === s.window ? fmtMax(s.limit) : `${fmtMax(s.limit)} (${fmtMax(s.window)})`;
	const tokStr = s.tokens === null ? "?" : fmt(s.tokens);
	const pctStr = s.tokens === null ? "?" : String(Math.floor(ratio * 100));
	const dur = s.startedAt !== undefined ? fmtDuration(now - s.startedAt) : "0m";

	const model = `${B}${s.modelName}${thinking ? ` (${thinking})` : ""}${R}`;
	const rest =
		` | ${bar} | ${W}~${tokStr}/${limitStr}${R} | ` + `${W}${pctStr}%${R} | ${Y}$${s.cost.toFixed(2)}${R} | ${W}${dur}${R}`;
	if (s.provider) {
		const withProvider = `${model}${P} · ${s.provider}${R}${rest}`;
		if (visibleWidth(withProvider) <= width) return withProvider;
	}
	return truncateToWidth(model + rest, width);
}

/** Add whole details in priority order, without taking width away from the existing segments. */
export function appendStatusLineDetails(
	line: string | undefined,
	theme: Theme,
	width: number,
	badges: readonly Badge[],
	branch: string | null,
): string | undefined {
	const grey = (text: string) => theme.fg("toolOutput", text);
	for (const label of ["MCP", "branch", "Lint", "LSP"] as const) {
		let item: string;
		if (label === "branch") {
			if (!branch) continue;
			item = grey(`⎇ ${branch}`);
		} else {
			const badge = badges.find((badge) => badge.label === label);
			if (!badge) continue;
			item = renderBadge(badge, theme);
		}
		const next = line === undefined ? item : line + grey(" | ") + item;
		if (visibleWidth(next) > width) break;
		line = next;
	}
	return line;
}

/** Other extensions' statuses on one line, sorted by key (as droid-statusline.ts did). */
export function renderExtensionStatuses(statuses: ReadonlyMap<string, string>, width: number): string | undefined {
	if (statuses.size === 0) return undefined;
	const text = Array.from(statuses.entries())
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([, t]) => sanitizeStatus(t))
		.join(" ");
	return truncateToWidth(text, width);
}
