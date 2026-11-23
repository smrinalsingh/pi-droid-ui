#!/usr/bin/env node
// Installs the Droid look for Pi: the droid-ui extension, the droid theme, and the pi-subagents / pi-lens
// panel settings it relies on. Everything it overwrites is backed up first and can be put back with --restore.
//
//   node install.mjs                 install
//   node install.mjs --dry-run       show what would change, change nothing
//   node install.mjs --restore <dir> put back the state saved in a backup folder printed by an install
import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TESTED_ON_PI = ["1.5.2", "1.6.0"];
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const here = dirname(fileURLToPath(import.meta.url));
const home = homedir();
const expandHome = (p) => (p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? join(home, p.slice(1)) : p);
const agentDir = resolve(expandHome(process.env.PI_CODING_AGENT_DIR?.trim() || join(home, ".pi", "agent")));
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const log = (msg) => console.log(`${dryRun ? "[dry-run] " : ""}${msg}`);

function fail(msg) {
	console.error(`pi-droid-ui: ${msg}`);
	process.exit(1);
}

function readJson(path) {
	if (!existsSync(path)) return {};
	const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
	if (!text.trim()) return {};
	let value;
	try {
		value = JSON.parse(text);
	} catch (error) {
		fail(`${path} is not valid JSON (${error.message}). Fix it and re-run; nothing was changed.`);
	}
	if (!isObject(value)) fail(`${path} does not hold a JSON object. Fix it and re-run; nothing was changed.`);
	return value;
}

/** pi-lens' own lookup order for its global config (PI_LENS_CONFIG_PATH, ~/.pi-lens, then the agent dir). */
function lensConfigPath() {
	if (process.env.PI_LENS_CONFIG_PATH) return resolve(process.env.PI_LENS_CONFIG_PATH);
	const legacy = join(home, ".pi-lens", "config.json");
	if (existsSync(legacy)) return legacy;
	const agentPath = join(agentDir, "extensions", "pi-lens.json");
	if (process.env.PI_CODING_AGENT_DIR?.trim() && existsSync(agentPath)) return agentPath;
	return legacy;
}

function restore(dir) {
	const manifestPath = join(dir, "manifest.json");
	if (!existsSync(manifestPath)) fail(`no manifest.json in ${dir}`);
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	for (const item of manifest.items) {
		log(item.backup ? `restore  ${item.path}` : `remove   ${item.path} (did not exist before)`);
		if (dryRun) continue;
		rmSync(item.path, { recursive: true, force: true });
		if (item.backup) {
			mkdirSync(dirname(item.path), { recursive: true });
			cpSync(join(dir, item.backup), item.path, { recursive: true });
		}
	}
	console.log("\nRestored. Fully restart Pi (quit and start it again).");
}

const restoreAt = args.indexOf("--restore");
if (restoreAt >= 0) {
	if (!args[restoreAt + 1]) fail("--restore needs the backup folder printed by the install");
	restore(resolve(args[restoreAt + 1]));
	process.exit(0);
}

// ---- Plan every change first, so invalid JSON stops the install before anything is touched. ----
const extSrc = join(here, "extensions", "droid-ui");
const themeSrc = join(here, "themes", "droid.json");
if (!existsSync(join(extSrc, "index.ts")) || !existsSync(themeSrc)) fail(`run this from the unzipped pi-droid-ui folder (missing files under ${here})`);

const settingsPath = join(agentDir, "settings.json");
const subagentConfigPath = join(agentDir, "extensions", "subagent", "config.json");
const lensPath = lensConfigPath();
const notes = [];

const settings = readJson(settingsPath);
settings.theme = "droid";
const sourceOf = (entry) => (typeof entry === "string" ? entry : isObject(entry) ? String(entry.source ?? "") : "");
const packages = Array.isArray(settings.packages) ? settings.packages : [];
if (Array.isArray(settings.packages)) {
	// pi-claude-code-ui patches the same transcript components; keep the package but load none of its extensions.
	settings.packages = packages.map((entry) => {
		if (!/pi-claude-code-ui/.test(sourceOf(entry))) return entry;
		notes.push("pi-claude-code-ui stays installed, with its extensions turned off (it restyles the same transcript).");
		return isObject(entry) ? { ...entry, extensions: [] } : { source: entry, extensions: [] };
	});
}
const companions = [
	["pi-subagents", "agent rows, agents tray or one-line agent notices"],
	["pi-lens", "LSP or Lint badge"],
	["pi-mcp-adapter", "MCP badge"],
];
for (const [name, feature] of companions) {
	if (!packages.some((entry) => sourceOf(entry).includes(name))) notes.push(`${name} is not listed in ${settingsPath}; without it there is no ${feature} (pi install npm:${name}).`);
}

const subagentConfig = readJson(subagentConfigPath);
Object.assign(subagentConfig, { asyncWidget: false, fleetView: false });

const lensConfig = readJson(lensPath);
lensConfig.widget = { ...(isObject(lensConfig.widget) ? lensConfig.widget : {}), visible: false };
lensConfig.ui = { ...(isObject(lensConfig.ui) ? lensConfig.ui : {}), issuesStatus: true };

// ---- Back up, then write. ----
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const backupDir = join(agentDir, "backups", `pi-droid-ui-${stamp}`);
const targets = [
	{ path: join(agentDir, "extensions", "droid-ui"), label: "extensions-droid-ui" },
	{ path: join(agentDir, "themes", "droid.json"), label: "themes-droid.json" },
	{ path: settingsPath, label: "settings.json" },
	{ path: subagentConfigPath, label: "subagent-config.json" },
	{ path: lensPath, label: "pi-lens-config.json" },
];
const manifest = { createdBy: "pi-droid-ui install.mjs", items: [] };
if (!dryRun) mkdirSync(backupDir, { recursive: true });
for (const { path, label } of targets) {
	const existed = existsSync(path);
	manifest.items.push({ path, backup: existed ? label : null });
	if (!existed) continue;
	log(`back up  ${path}`);
	if (!dryRun) cpSync(path, join(backupDir, label), { recursive: true });
}
if (!dryRun) {
	writeFileSync(join(backupDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
	// A copy of this script travels with the backup, so undo still works once the unzipped folder is gone.
	cpSync(fileURLToPath(import.meta.url), join(backupDir, "install.mjs"));
}

function writeJson(path, value) {
	log(`write    ${path}`);
	if (dryRun) return;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

const extDest = targets[0].path;
log(`install  ${extDest}`);
if (!dryRun) {
	// Replace rather than merge, so files dropped from a newer copy do not linger.
	rmSync(extDest, { recursive: true, force: true });
	cpSync(extSrc, extDest, { recursive: true });
}
log(`install  ${targets[1].path}`);
if (!dryRun) {
	mkdirSync(dirname(targets[1].path), { recursive: true });
	cpSync(themeSrc, targets[1].path);
}
writeJson(settingsPath, settings);
writeJson(subagentConfigPath, subagentConfig);
writeJson(lensPath, lensConfig);

let piVersion;
try {
	piVersion = execSync("pi --version", { encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch {
	notes.push("Could not run 'pi --version'; check that Pi is installed and on PATH.");
}
if (piVersion && !TESTED_ON_PI.includes(piVersion)) {
	notes.push(`This look was tested on Pi ${TESTED_ON_PI.join(", ")}; this machine runs Pi ${piVersion}. If Pi looks stock or stops drawing, use --restore.`);
}

console.log(`\n${dryRun ? "Dry run finished; nothing was changed." : "Installed."}`);
for (const note of notes) console.log(`- ${note}`);
if (!dryRun) {
	console.log(`\nFully restart Pi (quit and start it again; /reload is not enough).`);
	console.log(`To undo: node "${join(backupDir, "install.mjs")}" --restore "${backupDir}"`);
}
