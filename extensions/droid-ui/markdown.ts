/**
 * Markdown transformer for assistant replies. Pi prints `### ` in front of level 3+ headings; Droid shows
 * every heading as plain bold text, so deeper headings are rendered as level 2 (bold, no prefix).
 * Fenced code blocks are left untouched.
 */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const DEEP_HEADING = /^( {0,3})#{3,6}(?=[ \t]|$)/;

export function flattenDeepHeadings(markdown: string): string {
	if (!markdown.includes("###")) return markdown;
	const lines = markdown.split("\n");
	let fence: string | undefined;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const fenceMatch = FENCE_OPEN.exec(line);
		if (fence) {
			const marker = fenceMatch?.[1];
			if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = undefined;
			continue;
		}
		if (fenceMatch) {
			fence = fenceMatch[1];
			continue;
		}
		lines[i] = line.replace(DEEP_HEADING, "$1##");
	}
	return lines.join("\n");
}
