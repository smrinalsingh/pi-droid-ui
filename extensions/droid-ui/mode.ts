/**
 * Droid-style mode line and prompt mode (user decision 2026-11-17).
 *
 * The mode comes from the user's plan-mode extension through a public route: while its plan mode is on it sets
 * the footer status `plan-mode` (and clears it when off). Pi exposes extension statuses to footers as
 * `footerData.getExtensionStatuses()`; droid-ui's footer hands that provider to this module, and the panel and
 * the editor read the mode at render time. A status change already makes Pi redraw, so plan-mode toggles show
 * up without any extra event.
 *
 * Wording: "Auto · all tools available", not "tools run without asking". Other installed extensions can still
 * block a call (pi-lens read guard, duplicate-export guard) or ask first (pi-mcp-adapter project installs and
 * sampling, pi-subagents authority-policy actions), so only the absence of a mode-wide restriction is claimed.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { rgbColor, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";
import { PROMPT_LAVENDER } from "./layout";

/** Status key the plan-mode extension sets while plan mode is on (extensions/plan-mode/index.ts, PLAN_MODE_STATUS_KEY). */
export const PLAN_MODE_STATUS_KEY = "plan-mode";

export type PromptMode = "auto" | "plan";

/** Droid's mode-line orange (xterm 172), sampled from the Droid screenshot. */
export const MODE_ORANGE = rgbColor(0xd7, 0x87, 0x00);
/** The mode line starts at the prompt marker's column. */
export const MODE_LINE_COLUMN = 2;

const MODE_TEXT: Record<PromptMode, string> = {
	auto: "Auto · all tools available",
	plan: "Plan mode · read-only tools · Ctrl+Alt+P to leave",
};

type StatusProvider = { getExtensionStatuses(): ReadonlyMap<string, string> };

/** Shared, read-at-render-time view of the current prompt mode. */
export class ModeSource {
	private provider: StatusProvider | undefined;

	setStatusProvider(provider: StatusProvider | undefined): void {
		this.provider = provider;
	}

	get mode(): PromptMode {
		try {
			const status = this.provider?.getExtensionStatuses().get(PLAN_MODE_STATUS_KEY);
			return status && stripTerminalSequences(status).trim() ? "plan" : "auto";
		} catch {
			return "auto";
		}
	}
}

/** Session entries the plan-mode extension appends on every toggle (current and legacy astra-orchestrator name). */
const PLAN_STATE_ENTRY_TYPES = new Set(["plan-mode-state", "astra-orchestrator-plan-state"]);

interface BranchEntryLike {
	type?: unknown;
	id?: unknown;
	customType?: unknown;
	data?: unknown;
	message?: { role?: unknown };
}

/**
 * The mode each user prompt on a branch was sent in, keyed by session-entry id. Walks the branch in order:
 * plan-mode state entries switch the mode, user messages take the mode in force when they were appended.
 */
export function promptModesFromBranch(entries: readonly unknown[]): Map<string, PromptMode> {
	const modes = new Map<string, PromptMode>();
	let plan = false;
	for (const raw of entries) {
		const entry = raw as BranchEntryLike | null;
		if (!entry || typeof entry !== "object") continue;
		if (entry.type === "custom" && typeof entry.customType === "string" && PLAN_STATE_ENTRY_TYPES.has(entry.customType)) {
			const enabled = (entry.data as { enabled?: unknown } | undefined)?.enabled;
			if (typeof enabled === "boolean") plan = enabled;
		} else if (entry.type === "message" && entry.message?.role === "user" && typeof entry.id === "string") {
			modes.set(entry.id, plan ? "plan" : "auto");
		}
	}
	return modes;
}

export function renderModeLine(mode: PromptMode, theme: Theme, width: number): string {
	const color = mode === "plan" ? PROMPT_LAVENDER : MODE_ORANGE;
	return truncateToWidth(" ".repeat(MODE_LINE_COLUMN) + theme.style(MODE_TEXT[mode], { fg: color }), width, "…");
}
