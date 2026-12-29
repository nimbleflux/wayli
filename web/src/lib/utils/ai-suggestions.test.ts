// Unit tests for the AI suggestion-parsing helpers (ai-suggestions.ts).
// Covers the model-output contract that the plan-mode write path depends on:
// fenced/unfenced JSON, tolerant fixups for common LLM quirks, typed nav-link
// chips, the current-plan serializer, and the "looks like an unparseable
// proposal" heuristic that drives the visible parse-failed note.

import { describe, it, expect } from 'vitest';
import {
	safeJsonArrayParse,
	extractNavLinks,
	extractSuggestions,
	extractTurnSuggestions,
	looksLikeUnparsedProposal,
	repairTruncatedArray,
	serializeCurrentPlan,
	isSuggestionAlreadyInPlan,
	stripProposalBlocks
} from './ai-suggestions';

// Module-level fallback for the bullet-parser test path. Declared here (not in
// the describe block) so oxlint's consistent-function-scoping rule is satisfied.
const bulletFallback = (c: string) => [{ day: 1, title: c.slice(0, 3) }];
// A fenced block holding one item, and one plan item as the model writes it.
const block = (item: string) => `\`\`\`json\n[${item}]\n\`\`\``;
const planItem = (day: number, title: string) => `{"day":${day},"title":"${title}"}`;

describe('safeJsonArrayParse', () => {
	it('parses a well-formed JSON array', () => {
		const out = safeJsonArrayParse('[{"day":1,"title":"Museum"}]');
		expect(out).toHaveLength(1);
		expect(out![0].title).toBe('Museum');
	});

	it('returns null for an empty array', () => {
		expect(safeJsonArrayParse('[]')).toBeNull();
	});

	it('parses a single JSON object as a one-element array (the trip-create chip)', () => {
		const chip =
			'{"target":"trip","action":"create","day":0,"title":"Paris Summer Weekend","type":"trip","start_date":"2027-06-11","end_date":"2027-06-13","plan_items":[{"day":1,"title":"Explore Le Marais","time":"16:00"}]}';
		const out = safeJsonArrayParse(chip);
		expect(out).toHaveLength(1);
		expect(out![0].target).toBe('trip');
		expect(out![0].title).toBe('Paris Summer Weekend');
	});

	it('parses a single-quoted single object through the tolerant path', () => {
		const out = safeJsonArrayParse("{'target':'trip','action':'create','title':'Rome'}");
		expect(out).toHaveLength(1);
		expect(out![0].title).toBe('Rome');
	});

	it('returns null for a scalar', () => {
		expect(safeJsonArrayParse('"text"')).toBeNull();
		expect(safeJsonArrayParse('42')).toBeNull();
	});

	it('tolerates trailing commas before } and ]', () => {
		const out = safeJsonArrayParse('[{"day":1,"title":"A",},]');
		expect(out).toHaveLength(1);
		expect(out![0].title).toBe('A');
	});

	it('tolerates single-quoted keys and values', () => {
		const out = safeJsonArrayParse("[{'day':1,'title':'A'}]");
		expect(out).toHaveLength(1);
		expect(out![0].title).toBe('A');
	});

	it('returns null for genuinely broken input', () => {
		expect(safeJsonArrayParse('[this is not json')).toBeNull();
	});
});

describe('extractNavLinks', () => {
	it('parses a trip link', () => {
		const out = extractNavLinks('See [trip:abc-123|Berlin trip] for details.');
		expect(out).toHaveLength(1);
		expect(out[0].target).toBe('navigate');
		expect(out[0].href).toBe('/dashboard/travel?trip=abc-123');
		expect(out[0].title).toBe('Berlin trip');
	});

	it('parses a place link', () => {
		const out = extractNavLinks('[place:52.5,13.4|Brandenburg Gate]');
		expect(out).toHaveLength(1);
		expect(out[0].href).toBe('/dashboard/location-data?lat=52.5&lng=13.4');
	});

	it('parses a trip-plan link', () => {
		const out = extractNavLinks('[trip-plan:abc|Plan this trip]');
		expect(out).toHaveLength(1);
		expect(out[0].href).toBe('/dashboard/travel/abc/plan');
	});

	it('parses multiple links and is case-insensitive', () => {
		const out = extractNavLinks('[TRIP:a|x] and [place:1,2|y]');
		expect(out).toHaveLength(2);
	});

	it('ignores malformed brackets', () => {
		expect(extractNavLinks('[trip:nopipe]')).toHaveLength(0);
		expect(extractNavLinks('plain text')).toHaveLength(0);
	});
});

describe('extractSuggestions', () => {
	it('extracts from a ```json fenced block', () => {
		const content = 'Here:\n\n```json\n[{"day":1,"title":"A"}]\n```';
		const out = extractSuggestions(content);
		expect(out).toHaveLength(1);
		expect(out[0].title).toBe('A');
	});

	it('extracts the trip-create chip from a fenced single object', () => {
		const content = [
			'## Paris weekend',
			'',
			'Nothing has been saved yet.',
			'',
			'```json',
			'{"target":"trip","action":"create","day":0,"title":"Paris Summer Weekend","type":"trip","start_date":"2027-06-11","end_date":"2027-06-13","plan_items":[{"day":1,"title":"Explore Le Marais","time":"16:00"}]}',
			'```'
		].join('\n');
		const out = extractSuggestions(content);
		expect(out).toHaveLength(1);
		expect(out[0].target).toBe('trip');
		expect(out[0].start_date).toBe('2027-06-11');
	});

	it('extracts from a fence without the json tag', () => {
		const content = '```\n[{"day":1,"title":"A"}]\n```';
		expect(extractSuggestions(content)).toHaveLength(1);
	});

	it('takes the LAST raw JSON array when unfenced (avoids matching prose [1,2])', () => {
		const content = 'Numbers [1, 2] mean nothing.\n\n[{"day":2,"title":"B"}]';
		const out = extractSuggestions(content);
		expect(out).toHaveLength(1);
		expect(out[0].title).toBe('B');
	});

	it('falls back to nav links when no JSON array is present', () => {
		const content = 'Open [trip:abc|My trip].';
		const out = extractSuggestions(content);
		expect(out).toHaveLength(1);
		expect(out[0].target).toBe('navigate');
	});

	it('falls back to the provided bullet parser', () => {
		const out = extractSuggestions('no json here', bulletFallback);
		expect(out).toHaveLength(1);
	});

	it('returns [] when nothing parses and no fallback', () => {
		expect(extractSuggestions('just prose')).toEqual([]);
	});

	it('tolerates trailing commas in the fenced JSON', () => {
		const content = '```json\n[{"day":1,"title":"A",},]\n```';
		expect(extractSuggestions(content)).toHaveLength(1);
	});

	it('parses trip-composition suggestions (target: trip, approve/reject/create)', () => {
		const content = `Here are your pending suggestions:

\`\`\`json
[
  {"target":"trip","action":"approve","item_id":"abc","day":0,"title":"Detected Berlin"},
  {"target":"trip","action":"reject","item_id":"def","day":0,"title":"Detected Rome"}
]
\`\`\``;
		const out = extractSuggestions(content);
		expect(out).toHaveLength(2);
		expect(out[0].target).toBe('trip');
		expect(out[0].action).toBe('approve');
		expect(out[0].item_id).toBe('abc');
		expect(out[1].action).toBe('reject');
	});

	it('parses a trip-create suggestion with date fields', () => {
		const content =
			'```json\n[{"target":"trip","action":"create","day":0,"title":"Lisbon","start_date":"2024-10-10","end_date":"2024-10-14","primary_city":"Lisbon"}]\n```';
		const out = extractSuggestions(content);
		expect(out).toHaveLength(1);
		expect(out[0].target).toBe('trip');
		expect(out[0].start_date).toBe('2024-10-10');
		expect(out[0].end_date).toBe('2024-10-14');
	});

	// The plan contract puts the block at the end of the answer.
	it('plan-item arrays: a later block is the revision and wins', () => {
		const content =
			'```json\n[{"day":1,"title":"First draft"}]\n```\n\nRevised:\n\n```json\n[{"day":2,"title":"Revised"}]\n```';
		const out = extractSuggestions(content);
		expect(out).toHaveLength(1);
		expect(out[0].title).toBe('Revised');
	});

	it('two trip options become two chips, in the order the reply presents them', () => {
		const option = (title: string, startDate: string) =>
			`{"target":"trip","action":"create","day":0,"title":"${title}","start_date":"${startDate}"}`;
		const content = [
			'Here are two summer weekend options for Paris. You can accept the card for the one you prefer.',
			'',
			'## Option 1: Paris Summer Weekend',
			'',
			'```json',
			option('Paris Summer Weekend', '2027-06-11'),
			'```',
			'',
			'## Option 2: Vegan Weekend in Paris',
			'',
			'```json',
			option('Vegan Weekend in Paris', '2027-06-25'),
			'```'
		].join('\n');
		const out = extractSuggestions(content);
		expect(out).toHaveLength(2);
		expect(out[0].title).toBe('Paris Summer Weekend');
		expect(out[1].title).toBe('Vegan Weekend in Paris');
	});

	it('a chip block and a plan-item array keep their own rules', () => {
		const content =
			'```json\n[{"day":1,"title":"Plain items"}]\n```\n\n```json\n{"target":"trip","action":"create","title":"Trip"}\n```';
		const out = extractSuggestions(content);
		expect(out).toHaveLength(1);
		expect(out[0].target).toBe('trip');
	});

	// The model ran out of tokens while writing the block.
	it('keeps the complete items of a block that was cut off', () => {
		const content =
			'Plan:\n\n```json\n[{"day":1,"title":"A"},{"day":1,"title":"B"},{"day":2,"title":"C"';
		const out = extractSuggestions(content);
		expect(out.map((s) => s.title)).toEqual(['A', 'B']);
	});

	it('drops the items a page cannot act on and keeps the rest', () => {
		const content =
			'```json\n[{"day":1,"title":"A"},{"title":"No day"},{"day":"x","title":"Bad day"},{"day":2},{"action":"delete"},{"action":"update","item_id":"i1","changes":{"time":"10:00"}}]\n```';
		const out = extractSuggestions(content);
		expect(out.map((s) => s.title)).toEqual(['A', '']);
		expect(out[1].action).toBe('update');
	});

	it('normalises day and cost given as strings', () => {
		const content = '```json\n[{"day":"2","title":"A","cost":"12"}]\n```';
		const out = extractSuggestions(content);
		expect(out[0].day).toBe(2);
		expect(out[0].cost).toBe(12);
	});

	// A specialist may echo a tool result in a fence; result rows are not proposals.
	it('yields nothing from an echoed tool result', () => {
		const content =
			'```json\n[{"id":"u1","day_number":2,"title":"Existing item","start_time":"10:00"}]\n```';
		expect(extractSuggestions(content)).toEqual([]);
	});
});

describe('repairTruncatedArray', () => {
	it('keeps the complete objects and drops the one being written', () => {
		const raw = '[{"day":1,"title":"A"},{"day":2,"title":"B"},{"day":3,"ti';
		expect(repairTruncatedArray(raw)).toBe('[{"day":1,"title":"A"},{"day":2,"title":"B"}]');
	});

	it('is not fooled by braces and escaped quotes inside strings', () => {
		const raw =
			'[{"day":1,"title":"Braces } and { \\"quotes\\" here","cost":1},{"day":2,"title":"Cut';
		expect(repairTruncatedArray(raw)).toBe(
			'[{"day":1,"title":"Braces } and { \\"quotes\\" here","cost":1}]'
		);
	});

	it('returns null when no object is complete', () => {
		expect(repairTruncatedArray('[{"day":1,"tit')).toBeNull();
		expect(repairTruncatedArray('')).toBeNull();
	});
});

describe('extractTurnSuggestions', () => {
	it('keeps the proposals of the final message', () => {
		const final = `Plan:\n\n${block(planItem(1, 'A'))}`;
		const outputs = { kb: block(planItem(1, 'Specialist item')) };
		expect(extractTurnSuggestions(final, outputs).map((s) => s.title)).toEqual(['A']);
	});

	// Two specialists answered, so the final message is a rewrite without the block.
	it("reads the specialists' answers when the final message has no block", () => {
		const final = 'Here is a plan for your weekend. [trip:abc|My trip]';
		const outputs = {
			kb: `You like quiet cafés.\n\n${block(planItem(1, 'Café X'))}`,
			web: block(planItem(2, 'Market Y'))
		};
		const out = extractTurnSuggestions(final, outputs, bulletFallback);
		expect(out.map((s) => [s.target, s.title])).toEqual([
			['navigate', 'My trip'],
			['plan_item', 'Café X'],
			['plan_item', 'Market Y']
		]);
	});

	it('lists an item two specialists both proposed only once', () => {
		const outputs = { kb: block(planItem(1, 'Same')), web: block(planItem(1, 'Same')) };
		expect(extractTurnSuggestions('A plan.', outputs)).toHaveLength(1);
	});

	it("does not turn a specialist's bullet list into chips", () => {
		const outputs = { kb: '### Day 1\n- **Café X** — quiet, good coffee' };
		const out = extractTurnSuggestions('Here is a plan.', outputs, bulletFallback);
		// Only the final message goes through the bullet parser.
		expect(out).toEqual([{ day: 1, title: 'Her' }]);
	});

	it('returns the final message alone when no specialist output is stored', () => {
		expect(extractTurnSuggestions('no json here', undefined, bulletFallback)).toHaveLength(1);
	});
});

describe('looksLikeUnparsedProposal', () => {
	it('is true when a fence is present but parsing yielded nothing', () => {
		expect(looksLikeUnparsedProposal('```\nbroken\n```', [], true)).toBe(true);
	});

	it('is true when numbered bold bullets are present with no parse', () => {
		expect(looksLikeUnparsedProposal('1. **Museum**\n2. **Park**', [], true)).toBe(true);
	});

	it('is false when suggestions parsed successfully', () => {
		expect(
			looksLikeUnparsedProposal('```json\n[{"day":1}]\n```', [{ day: 1, title: 'x' }], true)
		).toBe(false);
	});

	it('is false when not in a context that accepts suggestions', () => {
		expect(looksLikeUnparsedProposal('```\nbroken\n```', [], false)).toBe(false);
	});
});

describe('serializeCurrentPlan', () => {
	it('serializes items with id, day, title, type, time', () => {
		const out = serializeCurrentPlan([
			{ id: 'i1', day_number: 1, title: 'Museum', type: 'sightseeing', start_time: '10:00' }
		]);
		expect(out).toBe('[CURRENT PLAN] #i1 d1 Museum (sightseeing) 10:00');
	});

	it('handles alt key shapes (item_id, day, time)', () => {
		const out = serializeCurrentPlan([{ item_id: 'i2', day: 3, title: 'Lunch', time: '13:00' }]);
		expect(out).toBe('[CURRENT PLAN] #i2 d3 Lunch 13:00');
	});

	it('returns empty string for an empty/missing plan', () => {
		expect(serializeCurrentPlan([])).toBe('');
		expect(serializeCurrentPlan(undefined)).toBe('');
		expect(serializeCurrentPlan(null)).toBe('');
	});
});

describe('isSuggestionAlreadyInPlan', () => {
	const plan = [
		{ id: 'i1', day_number: 1, title: 'Museum' },
		{ id: 'i2', day_number: 2, title: 'Lunch' }
	];

	it('matches a create suggestion by title + day', () => {
		expect(isSuggestionAlreadyInPlan({ day: 1, title: 'Museum', action: 'create' }, plan)).toBe(
			true
		);
		expect(isSuggestionAlreadyInPlan({ day: 1, title: 'Different', action: 'create' }, plan)).toBe(
			false
		);
	});

	it('is case-insensitive on title and trims whitespace', () => {
		expect(isSuggestionAlreadyInPlan({ day: 2, title: '  lunch  ', action: 'create' }, plan)).toBe(
			true
		);
	});

	it('matches update/delete by item_id', () => {
		expect(
			isSuggestionAlreadyInPlan({ day: 0, title: 'x', action: 'update', item_id: 'i1' }, plan)
		).toBe(true);
		expect(
			isSuggestionAlreadyInPlan({ day: 0, title: 'x', action: 'delete', item_id: 'nope' }, plan)
		).toBe(false);
	});

	it('ignores navigate suggestions', () => {
		expect(
			isSuggestionAlreadyInPlan({ day: 0, title: 'x', target: 'navigate', href: '/x' }, plan)
		).toBe(false);
	});

	it('returns false when the plan is empty', () => {
		expect(isSuggestionAlreadyInPlan({ day: 1, title: 'Museum' }, [])).toBe(false);
	});
});

describe('stripProposalBlocks', () => {
	const tripChip =
		'{"target":"trip","action":"create","day":0,"title":"Paris","start_date":"2027-06-11"}';

	it('strips the chip the message carries as an object', () => {
		const content = `Two options below.\n\n\`\`\`json\n${tripChip}\n\`\`\`\n\nPick one.`;
		const out = stripProposalBlocks(content);
		expect(out).toBe('Two options below.\n\nPick one.');
	});

	it('strips plan-item arrays that parse as proposals', () => {
		const content = 'Plan:\n\n```json\n[{"day":1,"title":"Louvre"}]\n```';
		expect(stripProposalBlocks(content)).toBe('Plan:');
	});

	it('keeps code blocks that are not proposals', () => {
		const content = 'Example:\n\n```json\n{"query":"SELECT 1"}\n```\n\nDone.';
		expect(stripProposalBlocks(content)).toBe(content);
	});

	it('hides the partial JSON of a proposal still streaming', () => {
		const content = 'Here is my plan.\n\n```json\n{"target":"trip","acti';
		expect(stripProposalBlocks(content)).toBe('Here is my plan.');
	});
});
