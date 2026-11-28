/**
 * Quiet pi-subagents surfaces: droid-ui's tray (`N agents working  ↓ to view`) replaces pi-subagents' async
 * widget above the editor and its FleetView line below it, so both are turned off in pi-subagents' global
 * config (`<agentDir>/extensions/subagent/config.json`), the same keys install.mjs writes.
 *
 * pi-subagents reads that file once when its extension loads, so this runs synchronously when droid-ui loads
 * (before pi-subagents in package order). Only absent keys are set: an explicit `true` is the user's opt-in.
 * `fleetView: false` keeps `/subagents-fleet`, notifications and events working.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const QUIET_SUBAGENT_KEYS = ["asyncWidget", "fleetView"] as const;
export type QuietSubagentKey = (typeof QUIET_SUBAGENT_KEYS)[number];

export interface QuietSubagentResult {
	/** `skipped`: the file is not a JSON object (or could not be read/written) and was left alone. */
	status: "updated" | "unchanged" | "skipped";
	changedKeys: QuietSubagentKey[];
}

/** pi-subagents' global config path (its `getConfigPath()`). */
export function subagentConfigPath(): string {
	return join(getAgentDir(), "extensions", "subagent", "config.json");
}

/** Sets `asyncWidget` and `fleetView` to `false` when absent. Idempotent; never throws. */
export function quietSubagentSurfaces(configPath = subagentConfigPath()): QuietSubagentResult {
	try {
		let config: Record<string, unknown> = {};
		if (existsSync(configPath)) {
			const text = readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
			if (text.trim()) {
				let parsed: unknown;
				try {
					parsed = JSON.parse(text);
				} catch {
					return { status: "skipped", changedKeys: [] };
				}
				if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return { status: "skipped", changedKeys: [] };
				config = parsed as Record<string, unknown>;
			}
		}
		const changedKeys = QUIET_SUBAGENT_KEYS.filter((key) => config[key] === undefined);
		if (changedKeys.length === 0) return { status: "unchanged", changedKeys };
		for (const key of changedKeys) config[key] = false;

		// Atomic write: concurrent Pi processes (subagent children load droid-ui too) never see a partial file.
		mkdirSync(dirname(configPath), { recursive: true });
		const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
		try {
			writeFileSync(tmpPath, `${JSON.stringify(config, null, "\t")}\n`, "utf8");
			renameSync(tmpPath, configPath);
		} catch (error) {
			rmSync(tmpPath, { force: true });
			throw error;
		}
		return { status: "updated", changedKeys };
	} catch {
		return { status: "skipped", changedKeys: [] };
	}
}
