// Resolve pi's own packages (peer dependencies) from the managed install, as pi does for extensions.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";

const install = process.env.PI_MANAGED_INSTALL_ROOT ?? join(homedir(), ".pi", "agent", "install");
const scope = join(install, "releases", readFileSync(join(install, "current-version"), "utf8").trim(), "node_modules", "@earendil-works");
function entry(name: string) {
	const dir = join(scope, name),
		exports = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).exports?.["."];
	return join(dir, typeof exports === "string" ? exports : exports?.import ?? "dist/index.js");
}
const entries: Record<string, string> = {
	"@earendil-works/pi-coding-agent": entry("pi-coding-agent"),
	"@earendil-works/pi-tui": entry("pi-tui"),
};
// Pi's factory gives the editor this app-level manager, which the package root only exports as a type.
export const piKeybindings = pathToFileURL(join(scope, "pi-coding-agent", "dist", "core", "keybindings.js")).href;
const droidUi = new URL("../extensions/droid-ui/", import.meta.url).href;
registerHooks({
	resolve(specifier, context, next) {
		// Node's TS loader does not resolve Droid's extensionless imports the way pi does.
		if (context.parentURL?.startsWith(droidUi) && specifier.startsWith("./") && !extname(specifier)) {
			return next(`${specifier}.ts`, context);
		}
		return next(entries[specifier] ?? specifier, context);
	},
});
