// Characters that fill a whole em in a proportional font: CJK, hangul,
// full-width forms and emoji. They count double, so a Japanese excerpt takes
// the same room as an English one.
const WIDE =
	/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\p{Extended_Pictographic}]/u;

// A sentence ends after these, and after a CJK full stop, which is not
// followed by a space.
const SENTENCE_END = /[.!?…]/;
const CJK_SENTENCE_END = /[\u3002\uff01\uff1f]/;

// Elements that have no place in a text preview.
const MEDIA = 'img, picture, svg, video, iframe, audio, object, embed, table, hr';

// Ending on a sentence or a word is worth giving up this much text; a cut
// further back would leave the preview too short.
const SLACK = 60;

function width(text: string): number {
	let total = 0;
	for (const ch of text) total += WIDE.test(ch) ? 2 : 1;
	return total;
}

function endsSentence(ch: string, next: string | undefined): boolean {
	if (CJK_SENTENCE_END.test(ch)) return true;
	// "3.5 km" and "St. Petersburg" are not sentence ends.
	return SENTENCE_END.test(ch) && (next === undefined || /\s/.test(next));
}

/**
 * Where to cut `text` so that it takes at most `budget`: after the last
 * sentence, else after the last word, else exactly at the budget. Returns -1
 * when only the start of a word would fit.
 */
function cutPoint(text: string, budget: number): number {
	const chars = Array.from(text);
	let used = 0;
	let at = 0;
	let word = -1;
	let sentence = -1;
	for (let i = 0; i < chars.length; i++) {
		const ch = chars[i];
		const size = WIDE.test(ch) ? 2 : 1;
		if (used + size > budget) break;
		used += size;
		at += ch.length;
		if (/\s/.test(ch)) word = at;
		if (endsSentence(ch, chars[i + 1])) sentence = at;
	}
	if (sentence >= 0 && used - sentence <= SLACK) return sentence;
	if (word > 0) return word;
	// No sentence or space to end on. Text that is not spaced (CJK) can be cut
	// anywhere; the start of a word cannot, and is left out whole.
	const last = chars[at - 1];
	if (last !== undefined && !WIDE.test(last) && /\s/.test(text)) return -1;
	return at;
}

/**
 * Shorten rendered HTML for a preview.
 *
 * The text is cut after about `maxChars` characters, at the end of a sentence
 * or a word. The cut removes whole nodes, so nothing is left open: no half a
 * link, no bold that never ends, no list item without text. Media are dropped
 * and links are unwrapped, because a preview is usually a card that is itself
 * one link. Call it in the browser with sanitised HTML: it cuts the rendered
 * DOM, which the server does not have.
 *
 * @returns The shortened HTML, and whether anything was left out.
 */
export function htmlExcerpt(html: string, maxChars: number): { html: string; truncated: boolean } {
	const host = document.createElement('div');
	host.innerHTML = html;

	let truncated = false;
	for (const el of host.querySelectorAll(MEDIA)) {
		el.remove();
		truncated = true;
	}
	for (const el of host.querySelectorAll('a')) el.replaceWith(...el.childNodes);

	const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
	let budget = maxChars;
	let boundary: Node | null = null;
	for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
		if (boundary) {
			node.remove();
			continue;
		}
		const size = width(node.data);
		if (size <= budget) {
			budget -= size;
			continue;
		}
		const at = cutPoint(node.data, budget);
		node.data = at < 0 ? '' : node.data.slice(0, at).trimEnd();
		boundary = node;
	}

	if (boundary) {
		// What follows the cut is gone: the rest of its block, then the later blocks.
		for (let node: Node | null = boundary; node && node !== host; node = node.parentNode) {
			while (node.nextSibling) node.nextSibling.remove();
		}
		truncated = true;
	}
	// What is left without text: a bold run, a list item, the block of a dropped image.
	for (const el of host.querySelectorAll('*')) {
		if (!el.textContent?.trim()) el.remove();
	}

	return { html: host.innerHTML, truncated };
}
