/**
 * Pure suggestion-parsing helpers for the AI assistant.
 *
 * Extracted from AiDrawer.svelte so the model-output contract (fenced/unfenced
 * JSON, tolerant fixups for common LLM quirks, and typed entity-link chips) is
 * unit-testable independent of the Svelte component. These functions have no
 * side effects and no access to component state.
 */

import type { PlanSuggestion } from '$lib/stores/ai-drawer';

export type ParsedSuggestion = PlanSuggestion;

/**
 * Tolerantly parse a JSON array string into suggestions. A single JSON object
 * — the trip-create chip's contract — parses as a one-element array. Handles
 * common LLM output quirks: trailing commas before `}`/`]`, and single-quoted
 * strings. Returns null when parsing fails or nothing usable remains.
 */
export function safeJsonArrayParse(raw: string): ParsedSuggestion[] | null {
	const fromParsed = (parsed: unknown): ParsedSuggestion[] | null => {
		if (Array.isArray(parsed)) return parsed.length > 0 ? parsed : null;
		// A proposal can be one object: the trip-create chip.
		if (parsed && typeof parsed === 'object') return [parsed as ParsedSuggestion];
		return null;
	};
	try {
		return fromParsed(JSON.parse(raw));
	} catch {
		// Fall through to tolerant fixups.
	}
	try {
		const fixed = raw
			.replace(/,\s*([}\]])/g, '$1') // trailing commas before } ]
			.replace(/'([^']*)'(\s*:)/g, '"$1"$2') // 'key':
			.replace(/:\s*'([^']*)'/g, ': "$1"') // : 'value'
			.replace(/'([^']*)'/g, '"$1"'); // remaining 'str'
		return fromParsed(JSON.parse(fixed));
	} catch {
		return null;
	}
}

/**
 * Rebuild an array from the complete objects of a block that was cut off
 * before its end (the model ran out of tokens mid-block). Returns null when
 * the block holds no complete object.
 */
export function repairTruncatedArray(raw: string): string | null {
	const objects: string[] = [];
	let depth = 0;
	let inString = false;
	let escaped = false;
	let start = -1;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (inString) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') inString = true;
		else if (ch === '{') {
			if (depth === 0) start = i;
			depth++;
		} else if (ch === '}' && depth > 0) {
			depth--;
			if (depth === 0) objects.push(raw.slice(start, i + 1));
		}
	}
	return objects.length > 0 ? `[${objects.join(',')}]` : null;
}

function toInteger(value: unknown): number | null {
	const n =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim() !== ''
				? Number(value)
				: NaN;
	return Number.isInteger(n) ? n : null;
}

function toNumber(value: unknown): number | null {
	const n =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim() !== ''
				? Number(value)
				: NaN;
	return Number.isFinite(n) ? n : null;
}

/**
 * Keep only the objects a page can act on, and normalise their value types.
 * A create needs a title (and a day for a plan item); an update, delete,
 * approve or reject needs an item id. A model echoing a tool result as a JSON
 * array yields no chips: result rows have neither a day nor an action.
 */
function sanitizeSuggestions(items: ParsedSuggestion[]): ParsedSuggestion[] {
	const out: ParsedSuggestion[] = [];
	for (const item of items) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
		const action = item.action ?? 'create';
		const target = item.target ?? 'plan_item';
		const title = typeof item.title === 'string' ? item.title.trim() : '';
		if (action !== 'create' && !item.item_id) continue;
		if (action === 'create' && !item.href) {
			if (title === '') continue;
			const day = toInteger(item.day);
			if (target === 'plan_item' && (day === null || day < 1)) continue;
		}
		out.push({
			...item,
			action,
			target,
			title,
			...(item.day !== undefined ? { day: toInteger(item.day) ?? item.day } : {}),
			...(item.cost !== undefined ? { cost: toNumber(item.cost) } : {})
		});
	}
	return out;
}

/**
 * Parse one block into usable suggestions, or null when it yields none.
 */
function parseItemBlock(raw: string): ParsedSuggestion[] | null {
	let items = safeJsonArrayParse(raw);
	if (!items) {
		const repaired = repairTruncatedArray(raw);
		items = repaired ? safeJsonArrayParse(repaired) : null;
	}
	if (!items) return null;
	const usable = sanitizeSuggestions(items);
	return usable.length > 0 ? usable : null;
}

/**
 * The fenced blocks of an answer, last first. A block that was never closed
 * comes first: it is the one the model was writing when it ran out of
 * tokens.
 */
function fencedBlocks(content: string): string[] {
	const closed = /```(?:json)?\s*\n?([\s\S]*?)```/gi;
	// What is left once every closed block is removed holds the unmatched fence.
	const rest = content.replace(closed, '');
	const lastFence = rest.lastIndexOf('```');
	const unclosed =
		lastFence === -1 ? null : rest.slice(lastFence).replace(/^```(?:json)?\s*\n?/i, '');
	// Last first.
	const blocks: string[] = [];
	for (const m of content.matchAll(closed)) blocks.unshift(m[1]);
	return unclosed !== null ? [unclosed, ...blocks] : blocks;
}

/**
 * The fenced blocks of an answer in document order, an unclosed one last
 * (it is the one being written). The order the reply presents is the order
 * the chips should appear in.
 */
function fencedBlocksInOrder(content: string): string[] {
	return fencedBlocks(content).reverse();
}

/**
 * Strip the proposal blocks from a reply for display. What the chips below
 * the message already represent should not also sit in the bubble as raw
 * JSON: every fenced block that parses as a proposal comes out, whatever
 * its shape (the trip chip is an object, plan items are an array). Code
 * blocks that are not proposals stay.
 *
 * A proposal still streaming has an opening fence with no close yet; its
 * partial JSON is hidden too, and reappears as prose-free chips once the
 * block closes.
 */
export function stripProposalBlocks(content: string): string {
	let out = content.replace(/```(?:json)?[ \t]*\n([\s\S]*?)```/g, (block, body: string) =>
		parseItemBlock(body) ? '' : block
	);
	// A proposal still streaming: an opening fence with no close yet. Odd
	// total fence count means the last one is unclosed; hide its tail.
	if ((out.match(/```/g) ?? []).length % 2 === 1) {
		out = out.slice(0, out.lastIndexOf('```'));
	}
	return out.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Parse typed entity links the model emits, e.g.
 *   [trip:<uuid>|Berlin trip]   [place:<lat>,<lng>|Brandenburg Gate]
 * into navigate suggestions (open via goto in the app).
 */
export function extractNavLinks(content: string): ParsedSuggestion[] {
	const out: ParsedSuggestion[] = [];
	const re = /\[(trip|place|trip-plan):([^\]|]+)\|([^\]]+)\]/gi;
	let m: RegExpExecArray | null;
	while ((m = re.exec(content)) !== null) {
		const kind = m[1].toLowerCase();
		const ref = m[2].trim();
		const label = m[3].trim();
		let href = '';
		if (kind === 'trip') href = `/dashboard/travel?trip=${encodeURIComponent(ref)}`;
		else if (kind === 'place') {
			const [lat, lng] = ref.split(',').map((s) => s.trim());
			href = `/dashboard/location-data?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`;
		} else if (kind === 'trip-plan') href = `/dashboard/travel/${encodeURIComponent(ref)}/plan`;
		if (href) out.push({ target: 'navigate', action: 'create', day: 0, title: label, href });
	}
	return out;
}

/**
 * Extract the structured suggestions from an assistant message.
 *
 * Fenced blocks that hold chips — a `target` that names what the chip acts
 * on, like `trip` — all contribute, in the order the reply presents them:
 * a reply can offer two weekends, one block each, and both belong on
 * screen. Plan-item arrays are not chips; there the older rule holds, a
 * later block is the revision of an earlier one and wins. When no fence
 * yields anything: the raw JSON arrays of the content, last first, then
 * typed entity-link chips ([trip:…|…]).
 *
 * A block that was cut off before its end yields the items it does hold.
 *
 * `fallback` lets the component inject its bullet parser without this module
 * depending on the page context (which is component state).
 */
export function extractSuggestions(
	content: string,
	fallback?: (content: string) => ParsedSuggestion[]
): ParsedSuggestion[] {
	const chipBlocks = fencedBlocksInOrder(content)
		.map((block) => parseItemBlock(block))
		.filter(
			(parsed): parsed is ParsedSuggestion[] =>
				!!parsed &&
				parsed.some(
					(s) => s.target !== undefined && s.target !== 'navigate' && s.target !== 'plan_item'
				)
		);
	if (chipBlocks.length > 0) {
		const collected: ParsedSuggestion[] = [];
		const seen = new Set<string>();
		for (const parsed of chipBlocks) {
			for (const suggestion of parsed) {
				const key = suggestionKey(suggestion);
				if (seen.has(key)) continue;
				seen.add(key);
				collected.push(suggestion);
			}
		}
		return collected;
	}
	for (const block of fencedBlocks(content)) {
		const parsed = parseItemBlock(block);
		if (parsed) return parsed;
	}
	const arrays = content.match(/\[\s*\{[\s\S]*?\}\s*\]/g);
	if (arrays) {
		for (let i = arrays.length - 1; i >= 0; i--) {
			const parsed = parseItemBlock(arrays[i]);
			if (parsed) return parsed;
		}
	}
	const nav = extractNavLinks(content);
	if (nav.length > 0) return nav;
	return fallback ? fallback(content) : [];
}

function suggestionKey(s: ParsedSuggestion): string {
	return [
		s.target,
		s.action,
		s.item_id ?? '',
		s.day ?? '',
		(s.title ?? '').trim().toLowerCase()
	].join('|');
}

/**
 * Suggestions for a whole turn. When two or more specialists answered,
 * Fluxbase rewrites their answers into one final message, and that rewrite
 * drops the JSON block. Each specialist's own answer is kept with the turn
 * (`agent_outputs`, keyed by specialist name), so it is read as well.
 *
 * The final message wins when it carries a proposal of its own. Otherwise the
 * proposals come from the specialists' answers, structure only: a bullet list
 * in a specialist's answer is not a proposal. The bullet parser runs for the
 * final message alone, and only when nobody produced a block.
 */
export function extractTurnSuggestions(
	content: string,
	agentOutputs: unknown,
	fallback?: (content: string) => ParsedSuggestion[]
): ParsedSuggestion[] {
	const own = extractSuggestions(content);
	if (own.some((s) => s.target !== 'navigate')) return own;

	const seen = new Set(own.map(suggestionKey));
	const merged = [...own];
	let found = false;
	if (agentOutputs && typeof agentOutputs === 'object') {
		for (const output of Object.values(agentOutputs)) {
			if (typeof output !== 'string') continue;
			for (const s of extractSuggestions(output)) {
				if (s.target !== 'navigate') found = true;
				const key = suggestionKey(s);
				if (seen.has(key)) continue;
				seen.add(key);
				merged.push(s);
			}
		}
	}
	if (found) return merged;
	return fallback ? extractSuggestions(content, fallback) : own;
}

/**
 * Whether an assistant turn *looks* like it proposed plan items but failed to
 * parse — a fence present, or numbered bold bullets that smell like items.
 * Used to show a visible "couldn't parse — ask me to resend" note instead of
 * silently rendering no chips.
 */
export function looksLikeUnparsedProposal(
	content: string,
	parsed: ParsedSuggestion[],
	canAccept: boolean
): boolean {
	if (!canAccept) return false;
	if (parsed.length > 0) return false;
	return /```/i.test(content) || /^\s*\d+\.\s+\*\*/m.test(content);
}

/**
 * Serialize current plan items into a compact context header so the model has
 * real item_ids for update/delete suggestions without a get-trip-plan RPC call
 * every turn. Returns '' when there are no items.
 */
export function serializeCurrentPlan(items: unknown): string {
	if (!Array.isArray(items) || items.length === 0) return '';
	try {
		const compact = items
			.map((it: any) => {
				const id = it?.id ?? it?.item_id ?? it?.itemId;
				const parts = [
					id ? `#${id}` : '',
					`d${it?.day_number ?? it?.day ?? '?'}`,
					it?.title ?? '',
					it?.type ? `(${it.type})` : '',
					it?.start_time ?? it?.time ?? ''
				].filter(Boolean);
				return parts.join(' ');
			})
			.join(' | ');
		return compact ? `[CURRENT PLAN] ${compact}` : '';
	} catch {
		return '';
	}
}

/**
 * Whether a suggestion already matches an item in the current plan — so a
 * reloaded conversation can't double-add an item (create matches by title+day,
 * update/delete by item_id).
 */
export function isSuggestionAlreadyInPlan(sug: ParsedSuggestion, items: unknown): boolean {
	if (sug.target === 'navigate') return false;
	if (!Array.isArray(items) || items.length === 0) return false;
	try {
		if ((sug.action === 'update' || sug.action === 'delete') && sug.item_id) {
			return items.some((it: any) => (it?.id ?? it?.item_id) === sug.item_id);
		}
		const title = (sug.title ?? '').trim().toLowerCase();
		const day = sug.day;
		return items.some(
			(it: any) =>
				(it?.day_number ?? it?.day) === day &&
				String(it?.title ?? '')
					.trim()
					.toLowerCase() === title
		);
	} catch {
		return false;
	}
}
