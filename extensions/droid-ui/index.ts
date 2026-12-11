/**
 * droid-ui: makes Pi look and work like Factory Droid (see SPEC.md and work/droid-ui-spec-addendum-A.md).
 *
 * - Transcript (Phase 1): one tool-renderer resolver for every tool, a Markdown transformer for headings, and
 *   transcript patches for the `⛬` hanging indent, `Thinking:` blocks, `>` past prompts and the one-line
 *   compaction notice (no public hook exists for those). Order patches keep notices and mid-run `!command`
 *   boxes at the point of the transcript where they happened instead of just above the input.
 * - Input area (Phase 2): plan widget, mode line with Pi Remote status, borderless `>` prompt editor,
 *   and a footer with the background tray, Droid status line (including health badges and git branch),
 *   and remaining extension statuses. `/statusline` toggles the footer.
 * - Plan (Phase 3): the `todo_write` tool; the list is rebuilt from the session branch.
 * - Subagents (Phase 4): collapsed `Agent`/`Workflow` rows, one-line notices, and the `N agents working`
 *   tray fed by pi-subagents' public event-bus RPC; ↓ on an empty prompt opens its fleet inspector. On load,
 *   pi-subagents' async widget and FleetView are turned off in its config when not set (subagent-config.ts).
 * - Colours: the `droid` theme in ~/.pi/agent/themes/droid.json.
 *
 * Headless processes (print/json/rpc, subagent children) only get the renderer resolver, the transformer and
 * the (inactive) todo_write tool; widgets, editor, footer, tray and patches are installed only in the TUI.
 */
import {
	AssistantMessageComponent,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Container, matchesKey, type TUI } from "@earendil-works/pi-tui";
import { AboveEditorPanel, DroidFooter } from "./bottom-panel";
import { DROID_EDITOR_FACTORY, DroidPromptEditor } from "./editor";
import { flattenDeepHeadings } from "./markdown";
import { ModeSource, type PromptMode, promptModesFromBranch } from "./mode";
import { installSubagentNoticePatch } from "./notices";
import { installOrderPatches } from "./order-patches";
import { type PlanItem, planFromBranch, registerTodoWriteTool, TODO_TOOL_NAME } from "./plan";
import { quietSubagentSurfaces } from "./subagent-config";
import { createSubagentRenderers } from "./subagent-rows";
import { setStickyPrompt } from "./sticky-prompt";
import { resolveDroidToolRenderers } from "./tool-renderers";
import { installTranscriptPatches, setPromptModeSource, setTranscriptTheme } from "./transcript-patches";
import { FLEET_COMMAND, SubagentTray } from "./tray";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_INTERVAL_MS = 80;
const PANEL_WIDGET_KEY = "droid-ui";

/** Markers pi-claude-code-ui leaves on Pi's prototypes; they stay in memory until Pi restarts. */
const CLAUDE_UI_MARKERS = [
	Symbol.for("pi-claude-style-tools:patched-assistant-message"),
	Symbol.for("pi-claude-style-tools:patched-container-render"),
];

function isTui(ctx: ExtensionContext): boolean {
	return ctx.hasUI && ctx.mode === "tui";
}

/** True when pi-claude-code-ui's patches are still active in this process (for example after /reload). */
export function claudeCodeUiPatchesLoaded(): boolean {
	try {
		const assistant: any = AssistantMessageComponent?.prototype;
		const container: any = Container?.prototype;
		return CLAUDE_UI_MARKERS.some((marker) => Boolean(assistant?.[marker] || container?.[marker]));
	} catch {
		return false;
	}
}

/** pi-tui exposes no focus getter; inspect the focused component structurally, as pi-subagents does. */
function editorHasFocus(tui: unknown): boolean {
	const focused = (tui as { focusedComponent?: unknown } | undefined)?.focusedComponent as Record<string, unknown> | undefined;
	return (
		!!focused &&
		typeof focused.render === "function" &&
		typeof focused.handleInput === "function" &&
		typeof focused.getText === "function" &&
		typeof focused.setText === "function"
	);
}

export default function droidUi(pi: ExtensionAPI): void {
	// First, so the config is in place before pi-subagents (loaded after droid-ui) reads it.
	let notifySubagentsQuieted = quietSubagentSurfaces().changedKeys.length > 0;
	let plan: PlanItem[] = [];
	let footerEnabled = true;
	let stickyPromptEnabled = true;
	let panelTui: TUI | undefined;
	let footerTui: unknown;
	let shellsRunning = () => false;
	let tray: SubagentTray | undefined;
	let removeTrayKey: (() => void) | undefined;
	// Prompt mode (auto / plan mode), read from the extension statuses the footer receives.
	const modes = new ModeSource();

	const requestRender = () => {
		try {
			panelTui?.requestRender();
		} catch {
			// The TUI is gone (shutdown); nothing to redraw.
		}
	};

	/**
	 * Past prompts' bar colour: the mode each prompt was sent in, read from the session branch (plan-mode state
	 * entries). The map is rebuilt only when a lookup misses and the branch leaf has moved since the last build.
	 */
	const installPromptModeSource = (ctx: ExtensionContext) => {
		let modesByEntry = new Map<string, PromptMode>();
		let builtForLeaf: string | null | undefined;
		setPromptModeSource({
			current: () => modes.mode,
			forEntry: (entryId) => {
				const known = modesByEntry.get(entryId);
				if (known) return known;
				try {
					const leaf = ctx.sessionManager.getLeafId();
					if (leaf === builtForLeaf) return undefined;
					modesByEntry = promptModesFromBranch(ctx.sessionManager.getBranch() as unknown[]);
					builtForLeaf = leaf;
					return modesByEntry.get(entryId);
				} catch {
					// Replaced session: the next session_start installs a fresh source.
					return undefined;
				}
			},
		});
	};

	const rebuildPlan = (ctx: ExtensionContext) => {
		try {
			plan = planFromBranch(ctx.sessionManager.getBranch() as never);
		} catch {
			plan = [];
		}
	};

	registerTodoWriteTool(pi, {
		get: () => plan,
		set: (items) => {
			plan = items;
			requestRender();
		},
	});

	pi.registerToolRenderer((toolName, next) => {
		if (toolName === "subagent") {
			try {
				return createSubagentRenderers(next());
			} catch {
				return next();
			}
		}
		return resolveDroidToolRenderers(toolName, next);
	});

	pi.registerMarkdownTransformer((markdown) => flattenDeepHeadings(markdown), { messageTypes: ["assistant"] });

	const commandAvailable = (name: string) => {
		try {
			return pi.getCommands().some((command) => command.name === name && command.source === "extension");
		} catch {
			return false;
		}
	};

	const trayCommand = () => (tray?.running ? FLEET_COMMAND : shellsRunning() ? "shells" : undefined);
	const trayHint = () => {
		const command = trayCommand();
		return !command || commandAvailable(command) ? "↓ to view" : `/${command} to view`;
	};

	const installFooter = (ctx: ExtensionContext) => {
		if (!footerEnabled) {
			ctx.ui.setFooter(undefined);
			return;
		}
		ctx.ui.setFooter((tui, theme, footerData) => {
			footerTui = tui;
			shellsRunning = () => footerData.getExtensionStatuses().has("shells");
			modes.setStatusProvider(footerData);
			return new DroidFooter(tui, {
				pi,
				ctx,
				theme,
				footerData,
				getTray: () => ({ count: tray?.running ?? 0, hint: trayHint() }),
			});
		});
	};

	const installEditor = (ctx: ExtensionContext) => {
		const previous = ctx.ui.getEditorComponent() as { [DROID_EDITOR_FACTORY]?: boolean } | undefined;
		// Another extension owns the editor: keep it rather than dropping its behaviour.
		if (previous && !previous[DROID_EDITOR_FACTORY]) return;
		const theme = ctx.ui.theme;
		const factory = Object.assign(
			(tui: any, editorTheme: any, keybindings: any) => new DroidPromptEditor(tui, editorTheme, keybindings, theme, pi.events, () => modes.mode),
			{ [DROID_EDITOR_FACTORY]: true },
		);
		ctx.ui.setEditorComponent(factory);
	};

	/** ↓ on an empty, focused prompt while agents run opens pi-subagents' fleet inspector. */
	const installTrayKey = (ctx: ExtensionContext) => {
		removeTrayKey?.();
		removeTrayKey = ctx.ui.onTerminalInput((data) => {
			try {
				if (!matchesKey(data, "down") || ctx.ui.getEditorText() !== "" || !editorHasFocus(footerTui)) return undefined;
				const command = trayCommand();
				if (!command || !commandAvailable(command)) return undefined;
				pi.sendUserMessage(`/${command}`, { expandPromptTemplates: true });
				return { consume: true };
			} catch {
				return undefined;
			}
		});
	};

	const installInputArea = (ctx: ExtensionContext) => {
		const theme = ctx.ui.theme;
		const attempt = (step: () => void) => {
			try {
				step();
			} catch {
				// Leave Pi's stock component for this part.
			}
		};
		attempt(() =>
			ctx.ui.setWidget(PANEL_WIDGET_KEY, (tui) => {
				panelTui = tui;
				return new AboveEditorPanel(theme, () => plan, modes, () => footerEnabled);
			}),
		);
		attempt(() => installEditor(ctx));
		attempt(() => {
			tray?.stop();
			tray = new SubagentTray(pi.events, () => {
				try {
					(footerTui as { requestRender?: () => void } | undefined)?.requestRender?.();
				} catch {
					// No TUI to redraw.
				}
			});
			tray.start();
		});
		attempt(() => installFooter(ctx));
		attempt(() => installTrayKey(ctx));
	};

	const syncStickyPrompt = (ctx: ExtensionContext) => {
		setStickyPrompt(claudeCodeUiPatchesLoaded() ? undefined : ctx.ui.theme, stickyPromptEnabled);
	};

	const deactivateTodoWrite = () => {
		try {
			const active = pi.getActiveTools();
			if (active.includes(TODO_TOOL_NAME)) pi.setActiveTools(active.filter((name) => name !== TODO_TOOL_NAME));
		} catch {
			// Leave the tool list unchanged.
		}
	};

	pi.on("session_start", (_event, ctx) => {
		rebuildPlan(ctx);
		if (!isTui(ctx)) {
			// The plan is only shown in the TUI; keep the tool and its guidance out of headless prompts.
			deactivateTodoWrite();
			return;
		}
		if (notifySubagentsQuieted) {
			notifySubagentsQuieted = false;
			ctx.ui.notify(
				"droid-ui: hid pi-subagents' async widget and FleetView (↓ opens the agent inspector). Restart Pi if they still show.",
				"info",
			);
		}
		if (claudeCodeUiPatchesLoaded()) {
			ctx.ui.notify("droid-ui: pi-claude-code-ui patches are still loaded in this process; restart Pi to use the droid transcript.", "warning");
		} else {
			try {
				setTranscriptTheme(ctx.ui.theme);
				installPromptModeSource(ctx);
				installTranscriptPatches();
			} catch {
				// Stock transcript rendering stays in place.
			}
		}
		try {
			installSubagentNoticePatch(ctx.ui.theme);
		} catch {
			// pi-subagents keeps its own notice blocks.
		}
		try {
			installOrderPatches();
		} catch {
			// Notices and mid-run `!command` boxes keep pi's stock placement.
		}
		try {
			const theme = ctx.ui.theme;
			ctx.ui.setWorkingIndicator({
				frames: SPINNER_FRAMES.map((frame) => theme.fg("accent", frame)),
				intervalMs: SPINNER_INTERVAL_MS,
			});
		} catch {
			// Keep Pi's default spinner.
		}
		syncStickyPrompt(ctx);
		installInputArea(ctx);
	});

	pi.on("session_tree", (_event, ctx) => {
		rebuildPlan(ctx);
		requestRender();
	});

	pi.on("session_shutdown", () => {
		setStickyPrompt(undefined, stickyPromptEnabled);
		tray?.stop();
		removeTrayKey?.();
		removeTrayKey = undefined;
	});

	// The status line reads the thinking level and model at render time; these only trigger the redraw.
	pi.on("thinking_level_select", () => requestRender());
	pi.on("model_select", () => requestRender());

	pi.registerCommand("sticky-prompt", {
		description: "Toggle the pinned prompt in the fullscreen transcript",
		handler: async (_args, ctx) => {
			if (!isTui(ctx)) return;
			stickyPromptEnabled = !stickyPromptEnabled;
			syncStickyPrompt(ctx);
			const state = stickyPromptEnabled ? "Sticky prompt enabled" : "Sticky prompt disabled";
			ctx.ui.notify(panelTui?.mode === "regular" ? `${state} (only shown in fullscreen mode)` : state, "info");
			requestRender();
		},
	});

	pi.registerCommand("statusline", {
		description: "Switch between the Droid footer and Pi's default footer",
		handler: async (_args, ctx) => {
			if (!isTui(ctx)) return;
			footerEnabled = !footerEnabled;
			installFooter(ctx);
			ctx.ui.notify(footerEnabled ? "Droid footer enabled" : "Default footer restored", "info");
		},
	});
}
