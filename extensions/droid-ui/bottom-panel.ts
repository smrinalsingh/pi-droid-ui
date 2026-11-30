/**
 * The area around the editor (SPEC Phase 2 and 3):
 *
 *   Plan · 2/5            <- plan widget, hidden when the list is empty
 *   │ ✓ done item
 *   │ ● current item
 *   │ ○ next item
 *                         <- blank line (only after a plan)
 *     Auto · all tools available    <- mode line (orange; lavender in plan mode)
 *                         <- editor top row (blank)
 *     > input
 *                         <- editor bottom row (blank)
 *   / for commands | Ctrl+O expand | ⎇ main     <- footer: hints, status line, extension statuses
 *   Opus 5.5 (xhigh) | ███░░ | ~394k/983k (1m) | 40% | $84.33 | 1h49m
 *
 * The thinking level lives in the status line next to the model (user decision 2026-11-17); the mode line
 * shows the prompt mode (see mode.ts). The footer is built from a list of line groups so later phases can add a group (for example a
 * background tray) above the hints without changing the rest.
 */
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import { type Badge, renderBadge, splitBadges } from "./badges";
import { formatKeyLabel } from "./layout";
import { PLAN_MODE_STATUS_KEY, type ModeSource, renderModeLine } from "./mode";
import { type PlanItem, renderPlanLines } from "./plan";
import { computeStatusLineStats, renderExtensionStatuses, renderStatusLine, type StatusLineStats } from "./statusline";
import { renderTrayLines } from "./tray";

const PLAN_COLUMN = 1;
/** Footer lines start at the reply-marker column, like the Plan header (addendum item 19). */
const FOOTER_COLUMN = 1;

/** Plan widget (when a plan exists), a blank line, then the mode line, directly above the editor. */
export class AboveEditorPanel implements Component {
	constructor(
		private readonly theme: Theme,
		private readonly getPlan: () => PlanItem[],
		private readonly modes?: ModeSource,
	) {}

	render(width: number): string[] {
		let plan: string[] = [];
		try {
			plan = renderPlanLines(this.getPlan(), this.theme, width, PLAN_COLUMN);
		} catch {
			plan = [];
		}
		if (!this.modes) return plan;
		try {
			const modeLine = renderModeLine(this.modes.mode, this.theme, width);
			return plan.length > 0 ? [...plan, "", modeLine] : [modeLine];
		} catch {
			return plan;
		}
	}

	invalidate(): void {}
}

export interface FooterSources {
	pi: ExtensionAPI;
	ctx: ExtensionContext;
	theme: Theme;
	footerData: { getExtensionStatuses(): ReadonlyMap<string, string>; getGitBranch(): string | null };
	keyText?: (id: "app.tools.expand") => string;
	/** Background tray: running agents and the hint that opens their view. */
	getTray?: () => { count: number; hint: string };
	/** Status keys another droid-ui line already shows (for example the plan-mode status on the mode line). */
	consumedStatusKeys?: () => readonly string[];
}

/** Statuses without the ones the mode line already shows. */
function withoutConsumed(statuses: ReadonlyMap<string, string>, consumed: readonly string[]): ReadonlyMap<string, string> {
	if (consumed.length === 0) return statuses;
	const rest = new Map(statuses);
	for (const key of consumed) rest.delete(key);
	return rest;
}

/** The plan-mode status is consumed whenever the mode line is drawn. */
export const MODE_LINE_STATUS_KEYS = [PLAN_MODE_STATUS_KEY] as const;

export function renderHintsLine(
	sources: Pick<FooterSources, "theme" | "footerData" | "keyText">,
	width: number,
	badges: Badge[] = [],
): string {
	const { theme } = sources;
	let expandKey = "Ctrl+O";
	try {
		expandKey = formatKeyLabel(sources.keyText?.("app.tools.expand"));
	} catch {
		expandKey = "Ctrl+O";
	}
	const grey = (text: string) => theme.fg("toolOutput", text);
	const parts = [grey("/ for commands"), grey(`${expandKey} expand`), ...badges.map((badge) => renderBadge(badge, theme))];
	let branch: string | null = null;
	try {
		branch = sources.footerData.getGitBranch();
	} catch {
		branch = null;
	}
	if (branch) parts.push(grey(`⎇ ${branch}`));
	return truncateToWidth(" ".repeat(FOOTER_COLUMN) + parts.join(grey(" | ")), width, "…");
}

/** Footer: hints, Droid status line, other extensions' statuses. Lines are line groups, not fixed slots. */
export class DroidFooter implements Component {
	private cached: StatusLineStats | undefined;
	private readonly timer: ReturnType<typeof setInterval>;

	constructor(
		private readonly tui: TUI | { requestRender(): void },
		private readonly sources: FooterSources,
	) {
		// Keep the session timer ticking while idle (as droid-statusline.ts did).
		this.timer = setInterval(() => this.tui.requestRender(), 30_000);
		(this.timer as { unref?: () => void }).unref?.();
	}

	dispose(): void {
		clearInterval(this.timer);
	}

	invalidate(): void {
		this.cached = undefined;
	}

	/** Thinking level for the status line, only for models that support reasoning. */
	private thinkingLabel(): string | undefined {
		try {
			if (!this.sources.ctx.model?.reasoning) return undefined;
			return this.sources.pi.getThinkingLevel() || "off";
		} catch {
			return undefined;
		}
	}

	render(width: number): string[] {
		const groups: string[][] = [];
		const indent = " ".repeat(FOOTER_COLUMN);
		const inner = Math.max(1, width - FOOTER_COLUMN);
		try {
			const tray = this.sources.getTray?.();
			if (tray) groups.push(renderTrayLines(tray.count, this.sources.theme, width, tray.hint, FOOTER_COLUMN, this.sources.footerData.getExtensionStatuses().get("shells")));
		} catch {
			// Skip the tray, keep the rest.
		}
		let badges: Badge[] = [];
		let rawStatuses: ReadonlyMap<string, string> = new Map();
		try {
			const consumed = this.sources.consumedStatusKeys?.() ?? [];
			const split = splitBadges(withoutConsumed(this.sources.footerData.getExtensionStatuses(), [...consumed, "shells"]));
			badges = split.badges;
			rawStatuses = split.remaining;
		} catch {
			// No badges; statuses stay raw below if they can be read.
			try {
				rawStatuses = withoutConsumed(this.sources.footerData.getExtensionStatuses(), ["shells"]);
			} catch {
				rawStatuses = new Map();
			}
		}
		try {
			groups.push([renderHintsLine(this.sources, width, badges)]);
		} catch {
			// Skip the hints line, keep the rest.
		}
		try {
			this.cached = computeStatusLineStats(this.sources.pi, this.sources.ctx, this.cached);
			groups.push([indent + renderStatusLine(this.cached, inner, Date.now(), this.thinkingLabel())]);
		} catch {
			// Stats unavailable (session not ready): skip the status line, keep the rest.
		}
		try {
			const statuses = renderExtensionStatuses(rawStatuses, inner);
			if (statuses !== undefined) groups.push([indent + statuses]);
		} catch {
			// Skip other extensions' statuses.
		}
		return groups.flat().map((line) => truncateToWidth(line, width));
	}
}
