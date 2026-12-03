/**
 * Transcript order patches for InteractiveMode (pi has no hook for where these are drawn):
 *
 * - Notices (`showStatus`, `showWarning`, `showError`, which `ctx.ui.notify` uses): stock pi appends them to
 *   the end of the chat. While a reply is being written that puts them under the growing reply, just above the
 *   input, until the next prompt. Here the rows a call appended are moved to just before the reply being
 *   written, as pi's own `addCustomEntryToChat` does for custom entries.
 * - `!command` / `!!command` typed during a run: stock pi holds the box in the area above the input
 *   (`pendingBashComponents`) and moves it to the end of the chat when the run ends. Here the box goes into the
 *   chat just before the reply being written (or at the end of the chat when there is none) and is never put in
 *   `pendingBashComponents`, so neither `updatePendingMessagesDisplay` nor `flushPendingBashComponents` draws or
 *   moves it again. Streaming output keeps going to the same component, wherever it sits.
 *
 * Only where a component is drawn changes; the session records the same entries as stock pi (so after `/reload`
 * or resume a mid-run `!command` shows after its run, where the session records it). Installed once per
 * process (marker on the prototype); every field is checked before use and any failure leaves stock behaviour.
 */
import { InteractiveMode } from "@earendil-works/pi-coding-agent";

type AnyFunction = (this: any, ...args: any[]) => any;

const ORDER_STOCK_METHODS = Symbol.for("droid-ui.order-stock-methods");
const BASH_PLACING_PUSH = Symbol.for("droid-ui.order-bash-placing-push");

const NOTICE_METHODS = ["showStatus", "showWarning", "showError"] as const;
/** Stock functions whose shape the `!command` placement relies on: they all go through `pendingBashComponents`. */
const PENDING_BASH_METHODS = ["handleBashCommand", "updatePendingMessagesDisplay", "flushPendingBashComponents"] as const;

function chatChildren(mode: any): unknown[] | undefined {
	const children = mode?.chatContainer?.children;
	return Array.isArray(children) ? children : undefined;
}

/** Index of the reply being written in the chat, or -1 when no reply component is in the chat. */
function streamingIndex(mode: any, children: unknown[]): number {
	const streaming = mode?.streamingComponent;
	return streaming ? children.indexOf(streaming) : -1;
}

function requestRender(mode: any): void {
	if (typeof mode?.ui?.requestRender === "function") mode.ui.requestRender();
}

/**
 * Stock `showStatus` updates its last status line in place, instead of adding another, when that line is the last
 * thing in the chat. A status line this patch moved sits just before the reply instead; put it back at the end for
 * the stock call so back-to-back statuses still merge. True when it was moved.
 */
function liftStatusLineBeforeReply(mode: any): boolean {
	const children = chatChildren(mode);
	if (!children || !mode?.lastStatusText || !mode?.lastStatusSpacer) return false;
	const index = streamingIndex(mode, children);
	if (index < 2 || children[index - 1] !== mode.lastStatusText || children[index - 2] !== mode.lastStatusSpacer) return false;
	children.push(...children.splice(index - 2, 2));
	return true;
}

/** Move the rows from `from` on (what a notice call appended) to just before the reply that was already being written. */
function moveNoticeBeforeReply(mode: any, from: number): void {
	const children = chatChildren(mode);
	if (!children || children.length <= from) return;
	const index = streamingIndex(mode, children);
	if (index < 0 || index >= from) return;
	const appended = children.splice(from);
	children.splice(index, 0, ...appended);
	requestRender(mode);
}

/** Put a mid-run `!command` box into the chat instead of the area above the input. False leaves it to stock pi. */
function placeBashBox(mode: any, box: unknown): boolean {
	if (!box || box !== mode?.bashComponent) return false;
	const children = chatChildren(mode);
	const pending = mode?.pendingMessagesContainer;
	if (!children || typeof pending?.removeChild !== "function" || !Array.isArray(pending.children)) return false;
	if (children.includes(box)) return false;
	pending.removeChild(box);
	const index = streamingIndex(mode, children);
	if (index >= 0) children.splice(index, 0, box);
	else children.push(box);
	requestRender(mode);
	return true;
}

/**
 * `handleBashCommand` adds the box to the area above the input and pushes it on `pendingBashComponents` in the
 * same synchronous step. Giving that list its own `push` places the box in the chat at that step and keeps it out
 * of the list. The list is replaced by a fresh array whenever pi flushes it, so each call arms the current one.
 */
function armPendingBashList(mode: any): void {
	const list = mode?.pendingBashComponents;
	if (!Array.isArray(list) || Object.prototype.hasOwnProperty.call(list, BASH_PLACING_PUSH)) return;
	if (!chatChildren(mode) || typeof mode?.pendingMessagesContainer?.removeChild !== "function") return;
	const push = function placingPush(this: unknown[], ...items: unknown[]): number {
		if (items.length === 1) {
			try {
				if (placeBashBox(mode, items[0])) return this.length;
			} catch {
				// Stock: the box waits in the area above the input.
			}
		}
		return Array.prototype.push.apply(this, items);
	};
	Object.defineProperty(list, "push", { value: push, enumerable: false, configurable: true, writable: true });
	Object.defineProperty(list, BASH_PLACING_PUSH, { value: true, enumerable: false, configurable: true });
}

function stockSourceUses(fn: AnyFunction, field: string): boolean {
	try {
		return Function.prototype.toString.call(fn).includes(field);
	} catch {
		return false;
	}
}

/** Install the order patches once per process. Returns false when InteractiveMode does not have the expected shape. */
export function installOrderPatches(): boolean {
	const proto: any = (InteractiveMode as any)?.prototype;
	if (!proto || typeof proto !== "object") return false;
	if (Object.prototype.hasOwnProperty.call(proto, ORDER_STOCK_METHODS)) return true;
	const noticesOk = NOTICE_METHODS.every((name) => typeof proto[name] === "function");
	const bashOk = PENDING_BASH_METHODS.every(
		(name) => typeof proto[name] === "function" && stockSourceUses(proto[name], "pendingBashComponents"),
	);
	if (!noticesOk && !bashOk) return false;

	const stock: Record<string, AnyFunction> = {};
	if (noticesOk) for (const name of NOTICE_METHODS) stock[name] = proto[name];
	if (bashOk) stock.handleBashCommand = proto.handleBashCommand;
	Object.defineProperty(proto, ORDER_STOCK_METHODS, { value: stock, enumerable: false, configurable: true });

	if (noticesOk) {
		for (const name of NOTICE_METHODS) {
			const stockNotice = stock[name]!;
			proto[name] = function droidOrderedNotice(this: any, ...args: any[]) {
				let from = -1;
				try {
					const lifted = name === "showStatus" && liftStatusLineBeforeReply(this);
					const length = chatChildren(this)?.length ?? -1;
					from = lifted ? length - 2 : length;
				} catch {
					from = -1;
				}
				try {
					return stockNotice.apply(this, args);
				} finally {
					if (from >= 0) {
						try {
							moveNoticeBeforeReply(this, from);
						} catch {
							// The notice stays where stock pi put it.
						}
					}
				}
			};
		}
	}
	if (bashOk) {
		const stockBash = stock.handleBashCommand!;
		proto.handleBashCommand = function droidOrderedBash(this: any, ...args: any[]) {
			try {
				armPendingBashList(this);
			} catch {
				// Stock placement.
			}
			return stockBash.apply(this, args);
		};
	}
	return true;
}
