/**
 * Health badges for the hints line (addendum item 17), derived from other extensions' footer statuses.
 *
 * - pi-mcp-adapter (`mcp`): `🔌 MCP: 4 servers enabled` / `MCP 2/4` → `MCP ✓`; failures → red `MCP ✗`.
 * - pi-lens (`pi-lens-lsp`): `LSP Active: …` / `LSP ✓` → `LSP ✓`; `LSP Failed: …` → red `LSP ✗`;
 *   `LSP Inactive` → grey `LSP –`.
 * - pi-lens (`pi-lens-issues`, enabled by `ui.issuesStatus` in ~/.pi-lens/config.json): `✓ clean` → `Lint ✓`;
 *   `!40W` → `Lint !40W` (yellow); `●2E !40W` → red `Lint ●2E !40W`; `⚠ 3 unchecked` → grey. This replaces the
 *   pi-lens panel under the editor, which is hidden with `widget.visible: false` (user decision 2026-11-17).
 * A status turned into a badge is left off the raw status line; anything not recognised stays there.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";

export type BadgeState = "ok" | "error" | "warning" | "idle";

export interface Badge {
	label: "MCP" | "LSP" | "Lint";
	state: BadgeState;
	/** Short detail shown after the label instead of the state glyph, e.g. `!40W`. */
	detail?: string;
}

export interface BadgeSplit {
	badges: Badge[];
	/** Statuses that did not become a badge, in their original form. */
	remaining: Map<string, string>;
}

function plain(text: string): string {
	return stripTerminalSequences(text).replace(/\s+/g, " ").trim();
}

export function mcpBadge(text: string): BadgeState | undefined {
	const value = plain(text);
	if (!/\bMCP\b/.test(value)) return undefined;
	if (/\b(fail|failed|error|errors)\b/i.test(value)) return "error";
	if (/\d+\s+servers?\s+enabled/i.test(value) || /\bMCP\s+\d+\/\d+\b/.test(value)) return "ok";
	return undefined;
}

export function lspBadge(text: string): BadgeState | undefined {
	const value = plain(text);
	if (!/\bLSP\b/.test(value)) return undefined;
	if (/LSP Failed\b/.test(value)) return "error";
	if (/LSP Active\b/.test(value) || /LSP ✓/.test(value)) return "ok";
	if (/LSP Inactive\b/.test(value) || /LSP ✗/.test(value)) return "idle";
	return undefined;
}

/** pi-lens issue tallies (`pi-lens-issues` status) as a `Lint` badge, or undefined when not recognised. */
export function lintBadge(text: string): Badge | undefined {
	const value = plain(text);
	if (!value) return undefined;
	if (/✓\s*clean/i.test(value)) return { label: "Lint", state: "ok" };
	const errors = /●\s*(\d+)E\b/.exec(value);
	const warnings = /!\s*(\d+)W\b/.exec(value);
	if (errors || warnings) {
		const detail = [errors ? `●${errors[1]}E` : "", warnings ? `!${warnings[1]}W` : ""].filter(Boolean).join(" ");
		return { label: "Lint", state: errors ? "error" : "warning", detail };
	}
	const unchecked = /(\d+)\s+unchecked/i.exec(value);
	if (unchecked) return { label: "Lint", state: "idle", detail: `⚠ ${unchecked[1]} unchecked` };
	return undefined;
}

export function splitBadges(statuses: ReadonlyMap<string, string>): BadgeSplit {
	const badges: Badge[] = [];
	const remaining = new Map<string, string>();
	for (const [key, text] of statuses) {
		if (key === "pi-lens-issues") {
			const lint = lintBadge(text);
			if (lint && !badges.some((badge) => badge.label === "Lint")) {
				badges.push(lint);
				continue;
			}
		}
		const mcp = key === "mcp" || /\bMCP\b/.test(plain(text)) ? mcpBadge(text) : undefined;
		if (mcp && !badges.some((badge) => badge.label === "MCP")) {
			badges.push({ label: "MCP", state: mcp });
			continue;
		}
		const lsp = key === "pi-lens-lsp" || /\bLSP\b/.test(plain(text)) ? lspBadge(text) : undefined;
		if (lsp && !badges.some((badge) => badge.label === "LSP")) {
			badges.push({ label: "LSP", state: lsp });
			continue;
		}
		remaining.set(key, text);
	}
	badges.sort((a, b) => a.label.localeCompare(b.label));
	return { badges, remaining };
}

export function renderBadge(badge: Badge, theme: Theme): string {
	if (badge.state === "error") return theme.fg("error", `${badge.label} ${badge.detail ?? "✗"}`);
	if (badge.state === "warning") return `${theme.fg("toolOutput", badge.label)} ${theme.fg("warning", badge.detail ?? "!")}`;
	if (badge.state === "idle") return theme.fg("dim", `${badge.label} ${badge.detail ?? "–"}`);
	return `${theme.fg("toolOutput", badge.label)} ${theme.fg("success", "✓")}`;
}
