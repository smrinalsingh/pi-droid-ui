/**
 * The area around the editor (SPEC Phase 2 and 3):
 *
 *   Plan · 2/5            <- plan widget, hidden when the list is empty
 *   │ ✓ done item
 *   │ ● current item
 *   │ ○ next item
 *                         <- blank line (only after a plan)
 *     Auto · all tools available                         rc ● 1  <- mode line (lavender in plan mode)
 *                         <- editor top row (blank)
 *     > input
 *                         <- editor bottom row (blank)
 *   ● 1 agent · 2 shells   ↓ to view                              <- optional tray
 *   Opus 5.5 (xhigh) | ███░░ | ~394k/983k (1m) | 40% | $84.33 | 1h49m | MCP ✓ | ⎇ main | Lint !40W | LSP ✓
 *   …                                                             <- any remaining extension statuses
 *
 * The thinking level lives in the status line next to the model (user decision 2026-11-17); the mode line
 * shows the prompt mode (see mode.ts) and optional Pi Remote status.
 */
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import { type Badge, splitBadges } from "./badges";
import { type ModeSource, PLAN_MODE_STATUS_KEY, RC_STATUS_KEY, renderModeLine } from "./mode";
import { type PlanItem, renderPlanLines } from "./plan";
import {
	appendStatusLineDetails,
	computeStatusLineStats,
	renderExtensionStatuses,
	renderStatusLine,
	type StatusLineStats,
} from "./statusline";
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
		private readonly showRcStatus: () => boolean = () => true,
	) {}

	render(width: number): string[] {
		let plan: string[] = [];
		try {
			plan = renderPlanLines(this.getPlan(), this.theme, width, PLAN_COLUMN);
		} catch {
			plan = [];
		}
		if (!this.modes) return plan;
		let rcStatus: string | undefined;
		try {
			if (this.showRcStatus()) rcStatus = this.modes.rcStatus;
		} catch {
			// Keep drawing the plain mode line if the remote status cannot be read.
		}
		try {
			const modeLine = renderModeLine(this.modes.mode, this.theme, width, rcStatus);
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
	/** Background tray: running agents and the hint that opens their view. */
	getTray?: () => { count: number; hint: string };
}

/** Footer: optional tray, Droid status line, other extensions' statuses. */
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
			const statuses = new Map(this.sources.footerData.getExtensionStatuses());
			statuses.delete(PLAN_MODE_STATUS_KEY);
			statuses.delete(RC_STATUS_KEY);
			statuses.delete("shells");
			rawStatuses = statuses;
			const split = splitBadges(statuses);
			badges = split.badges;
			rawStatuses = split.remaining;
		} catch {
			// If badges cannot be recognized, keep the unconsumed statuses raw.
		}
		let statusLine: string | undefined;
		try {
			this.cached = computeStatusLineStats(this.sources.pi, this.sources.ctx, this.cached);
			statusLine = renderStatusLine(this.cached, inner, Date.now(), this.thinkingLabel());
		} catch {
			// Stats unavailable (session not ready): show just the badges and branch if available.
		}
		let branch: string | null = null;
		try {
			branch = this.sources.footerData.getGitBranch();
		} catch {
			// Still show the status line and badges.
		}
		try {
			statusLine = appendStatusLineDetails(statusLine, this.sources.theme, inner, badges, branch);
		} catch {
			// Skip the details, keep the base status line.
		}
		if (statusLine !== undefined) groups.push([indent + statusLine]);
		try {
			const statuses = renderExtensionStatuses(rawStatuses, inner);
			if (statuses !== undefined) groups.push([indent + statuses]);
		} catch {
			// Skip other extensions' statuses.
		}
		return groups.flat().map((line) => truncateToWidth(line, width));
	}
}
