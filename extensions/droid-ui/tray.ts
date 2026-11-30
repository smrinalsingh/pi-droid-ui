/**
 * Background tray (addendum item 16): `<N> agent(s) working  ↓ to view` between the editor and the hints.
 *
 * Data comes from pi-subagents' public in-process event-bus RPC (docs/extension-api.md): the `status` method's
 * `data.fleet.totalActive`, re-read when one of its documented events fires. Reads are coalesced (one per
 * 250 ms, one in flight); there is no polling timer. Without pi-subagents no reply arrives and the tray
 * stays hidden.
 */
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

const RPC_REQUEST = "subagents:rpc:v1:request";
const RPC_REPLY_PREFIX = "subagents:rpc:v1:reply:";
/** Events that mean the background job view may have changed (from pi-subagents' ping capabilities). */
const REFRESH_EVENTS = [
	"subagents:rpc:v1:ready",
	"subagent:jobs-changed",
	"subagent:async-started",
	"subagent:async-complete",
	"subagent:child-status",
	"subagent:process-terminal",
];
const COALESCE_MS = 250;
const REPLY_TIMEOUT_MS = 5000;

/** pi-subagents' command that opens its live fleet inspector. */
export const FLEET_COMMAND = "subagents-fleet";

interface StatusReply {
	success?: boolean;
	data?: {
		fleet?: { totalActive?: unknown };
		asyncSnapshot?: { runs?: Array<{ state?: unknown; status?: unknown }> };
	};
}

/** Number of running agents in a `status` reply, or undefined when the reply has no usable data. */
export function activeAgentCount(reply: unknown): number | undefined {
	const value = reply as StatusReply | undefined;
	if (!value?.success || !value.data) return undefined;
	const total = value.data.fleet?.totalActive;
	if (typeof total === "number" && Number.isFinite(total)) return Math.max(0, Math.floor(total));
	const runs = value.data.asyncSnapshot?.runs;
	if (Array.isArray(runs)) {
		return runs.filter((run) => ["running", "queued"].includes(String(run?.state ?? run?.status ?? ""))).length;
	}
	return undefined;
}

export class SubagentTray {
	private active = 0;
	private unsubscribers: Array<() => void> = [];
	private timer: ReturnType<typeof setTimeout> | undefined;
	private inFlight = false;
	private pendingRefresh = false;

	constructor(
		private readonly events: ExtensionAPI["events"],
		private readonly onChange: () => void,
	) {}

	get running(): number {
		return this.active;
	}

	start(): void {
		this.stop();
		for (const name of REFRESH_EVENTS) {
			try {
				this.unsubscribers.push(this.events.on(name, () => this.schedule()));
			} catch {
				// Event bus unavailable; the tray stays hidden.
			}
		}
		this.schedule(0);
	}

	stop(): void {
		for (const unsubscribe of this.unsubscribers.splice(0)) {
			try {
				unsubscribe();
			} catch {
				// Already gone.
			}
		}
		if (this.timer) clearTimeout(this.timer);
		this.timer = undefined;
	}

	private schedule(delay = COALESCE_MS): void {
		if (this.timer) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.refresh();
		}, delay);
		(this.timer as { unref?: () => void }).unref?.();
	}

	private refresh(): void {
		if (this.inFlight) {
			this.pendingRefresh = true;
			return;
		}
		this.inFlight = true;
		const requestId = randomUUID();
		let settled = false;
		let unsubscribe: (() => void) | undefined;
		const finish = (reply?: unknown) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			try {
				unsubscribe?.();
			} catch {
				// Already gone.
			}
			this.inFlight = false;
			const count = reply === undefined ? undefined : activeAgentCount(reply);
			if (count !== undefined && count !== this.active) {
				this.active = count;
				this.onChange();
			}
			if (this.pendingRefresh) {
				this.pendingRefresh = false;
				this.schedule();
			}
		};
		const timeout = setTimeout(() => finish(), REPLY_TIMEOUT_MS);
		(timeout as { unref?: () => void }).unref?.();
		try {
			unsubscribe = this.events.on(`${RPC_REPLY_PREFIX}${requestId}`, (reply) => finish(reply));
			this.events.emit(RPC_REQUEST, { version: 1, requestId, method: "status", params: {} });
		} catch {
			finish();
		}
	}
}

/** Tray line, or nothing when no agent runs. `hint` is the working way to open the fleet view. */
export function renderTrayLines(count: number, theme: Theme, width: number, hint: string, pad = 1, shells?: string): string[] {
	if ((count <= 0 && !shells) || width <= 0) return [];
	const agents = count > 0 ? `${count} agent${count === 1 ? "" : "s"} working` : undefined;
	const label = theme.bold(theme.fg("accent", [agents, shells].filter(Boolean).join(" · ")));
	return [truncateToWidth(`${" ".repeat(pad)}${label}${theme.fg("toolOutput", `  ${hint}`)}`, width, "…")];
}
