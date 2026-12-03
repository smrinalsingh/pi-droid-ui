/**
 * Droid-style mode line and prompt mode (user decision 2026-11-17).
 *
 * The mode comes from the user's plan-mode extension through a public route: while its plan mode is on it sets
 * the footer status `plan-mode` (and clears it when off). Droid's footer shares its status provider so the
 * editor can read the current mode and the mode line can also show Pi Remote's status when the Droid footer
 * is active. Pi's `setStatus` requests a TUI redraw, including the widget above the editor.
 *
 * Wording: "Auto · all tools available", not "tools run without asking". Other installed extensions can still
 * block a call (pi-lens read guard, duplicate-export guard) or ask first (pi-mcp-adapter project installs and
 * sampling, pi-subagents authority-policy actions), so only the absence of a mode-wide restriction is claimed.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { rgbColor, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { PROMPT_LAVENDER } from "./layout";

/** Status key the plan-mode extension sets while plan mode is on (extensions/plan-mode/index.ts, PLAN_MODE_STATUS_KEY). */
export const PLAN_MODE_STATUS_KEY = "plan-mode";
export const RC_STATUS_KEY = "rc";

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

/** Shared, read-at-render-time view of the current prompt mode and Pi Remote status. */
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

	get rcStatus(): string | undefined {
		return this.provider?.getExtensionStatuses().get(RC_STATUS_KEY);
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

export function renderModeLine(mode: PromptMode, theme: Theme, width: number, rcStatus?: string): string {
	const color = mode === "plan" ? PROMPT_LAVENDER : MODE_ORANGE;
	const left = " ".repeat(MODE_LINE_COLUMN) + theme.style(MODE_TEXT[mode], { fg: color });
	const plain = truncateToWidth(left, width, "…");
	try {
		if (rcStatus) {
			const rc = rcStatus.replace(/[\r\n\u2028\u2029]/g, "");
			const rcWidth = visibleWidth(rc);
			const gap = width - 1 - visibleWidth(left) - rcWidth;
			if (rcWidth > 0 && gap >= 2) return left + " ".repeat(gap) + rc;
		}
	} catch {
		// The remote status is optional; keep drawing the mode itself.
	}
	return plain;
}
