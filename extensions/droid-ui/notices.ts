/**
 * One-line pi-subagents notices (addendum item 15).
 *
 * pi-subagents posts completion and attention notices as custom messages and draws them with its own message
 * renderer (a `[subagent] …` block). Pi has no hook to restyle another extension's renderer, so this is a
 * guarded patch of CustomMessageComponent: for the notice types below, while collapsed, the component shows
 * one grey line `• worker finished · 1m 4s` (red for failures). Expanded (Ctrl+O or a click) it is the stock
 * component with pi-subagents' full view. Any other custom message, or a notice that cannot be read, is left
 * untouched.
 */
import { CustomMessageComponent, type Theme } from "@earendil-works/pi-coding-agent";
import { fitLine, gutterPad, markerGutter, NOTICE_BULLET } from "./layout";
import { formatRunDuration } from "./subagent-rows";

type Tone = "toolOutput" | "error" | "warning";

interface NoticeLine {
	text: string;
	tone: Tone;
}

const STATUS_WORDS: Record<string, { word: string; tone: Tone }> = {
	completed: { word: "finished", tone: "toolOutput" },
	failed: { word: "failed", tone: "error" },
	paused: { word: "paused", tone: "warning" },
	stopped: { word: "stopped", tone: "warning" },
	"timed out": { word: "timed out", tone: "error" },
};

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function clean(text: unknown): string {
	return typeof text === "string" ? text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim() : "";
}

function completionLine(details: Record<string, unknown> | undefined): NoticeLine | undefined {
	const runs = Array.isArray(details?.runs) ? details!.runs.map(record).filter(Boolean) as Record<string, unknown>[] : [];
	if (runs.length === 0) return undefined;
	if (runs.length === 1) {
		const run = runs[0]!;
		const status = STATUS_WORDS[clean(run.status)];
		if (!status) return undefined;
		const agent = clean(run.agent) || "background run";
		const duration = typeof run.durationMs === "number" ? formatRunDuration(run.durationMs) : "";
		return { text: [`${agent} ${status.word}`, duration].filter(Boolean).join(" · "), tone: status.tone };
	}
	const failed = runs.filter((run) => clean(run.status) === "failed").length;
	const text = `${runs.length} background runs finished${failed > 0 ? ` · ${failed} failed` : ""}`;
	return { text, tone: failed > 0 ? "error" : "toolOutput" };
}

/** The one-line form of a pi-subagents notice, or undefined to keep the stock rendering. */
export function subagentNoticeLine(message: { customType?: unknown; details?: unknown }): NoticeLine | undefined {
	const details = record(message?.details);
	switch (message?.customType) {
		case "subagent-notify":
			return completionLine(details);
		case "subagent-incremental-child-notify": {
			const status = STATUS_WORDS[clean(details?.outcome)];
			const key = clean(details?.childKey);
			return status && key ? { text: `${key} ${status.word}`, tone: status.tone } : undefined;
		}
		case "subagent_control_notice": {
			const event = record(details?.event);
			const agent = clean(event?.agent);
			const type = clean(event?.type);
			if (!agent || !type) return undefined;
			return { text: `${agent} ${type.replaceAll("_", " ")}`, tone: type === "needs_attention" ? "warning" : "toolOutput" };
		}
		default:
			return undefined;
	}
}

const STOCK_NOTICE_METHODS = Symbol.for("droid-ui.notice-stock-methods");
type AnyFunction = (this: any, ...args: any[]) => any;

let noticeTheme: Theme | undefined;

function noticeRender(component: any, width: number): string[] | undefined {
	if (component?._expanded) return undefined;
	const line = subagentNoticeLine(component?.message ?? {});
	if (!line || !noticeTheme) return undefined;
	const pad = gutterPad(component.outputPad);
	const theme = noticeTheme;
	const bullet = theme.fg(line.tone === "toolOutput" ? "toolOutput" : line.tone, NOTICE_BULLET);
	return ["", fitLine(`${markerGutter(pad, bullet)}${" ".repeat(pad)}${theme.fg(line.tone, line.text)}`, width)];
}

/** Install the notice patch (idempotent: the stock methods are kept once per prototype). */
export function installSubagentNoticePatch(theme: Theme): boolean {
	noticeTheme = theme;
	const proto: any = CustomMessageComponent?.prototype;
	if (!proto || typeof proto.render !== "function") return false;
	if (!Object.prototype.hasOwnProperty.call(proto, STOCK_NOTICE_METHODS)) {
		Object.defineProperty(proto, STOCK_NOTICE_METHODS, {
			value: { render: proto.render, handleMouse: proto.handleMouse },
			enumerable: false,
			configurable: true,
		});
	}
	const stock = proto[STOCK_NOTICE_METHODS] as { render: AnyFunction; handleMouse?: AnyFunction };
	proto.render = function droidNoticeRender(this: any, width: number) {
		try {
			const lines = noticeRender(this, width);
			if (lines) return lines;
		} catch {
			// Fall through to the stock block.
		}
		return stock.render.call(this, width);
	};
	proto.handleMouse = function droidNoticeMouse(this: any, event: any) {
		try {
			if (!this._expanded && subagentNoticeLine(this.message ?? {}) && event?.type === "click" && event.button === "left") {
				this.setExpanded?.(true);
				return { handled: true };
			}
		} catch {
			// Stock handling below.
		}
		return stock.handleMouse?.call(this, event);
	};
	return true;
}
