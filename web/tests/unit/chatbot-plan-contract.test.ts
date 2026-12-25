import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The assistant's write contract lives in three trees that deploy together
 * but are edited separately: the chatbot prompt (what the model is told to
 * emit), the SQL function (what the server accepts) and the clients (what
 * they show and forward). Nothing type-checks across them, so a rename on one
 * side is invisible until a user's proposal is refused with "unknown field" —
 * or worse, until an approval card describes a call the server rejects. These
 * tests pin the three together.
 */

const repoRoot = resolve(import.meta.dirname, '../../..');
const read = (rel: string) => readFileSync(resolve(repoRoot, rel), 'utf8');

const chatbot = read('fluxbase/chatbots/wayli-assistant.ts');
const schema = read('fluxbase/schema/public.sql');
const drawerStore = read('web/src/lib/stores/ai-drawer.ts');
const tripSuggestionService = read('web/src/lib/services/trip-suggestion.service.ts');

function between(text: string, from: string, to: string): string {
	const start = text.indexOf(from);
	expect(start, `expected to find "${from}"`).toBeGreaterThan(-1);
	const end = text.indexOf(to, start + from.length);
	expect(end, `expected to find "${to}" after "${from}"`).toBeGreaterThan(-1);
	return text.slice(start + from.length, end);
}

function functionBody(name: string): string {
	const start = schema.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
	expect(start, `${name} exists in the declarative schema`).toBeGreaterThan(-1);
	return schema.slice(start, schema.indexOf('\n$$;', start));
}

function rpcFile(name: string): string {
	return read(`fluxbase/rpc/${name}.sql`);
}

function rpcInputs(name: string): Set<string> {
	const match = rpcFile(name).match(/@fluxbase:input\s+(\{.*\})/);
	expect(match, `${name} declares its @fluxbase:input`).not.toBeNull();
	return new Set(Object.keys(JSON.parse(match![1])).map((key) => key.replace(/\?$/, '')));
}

describe('plan RPC contract: prompt ↔ SQL', () => {
	// What the function reads: every `v_change ->> 'key'` in its body.
	const sqlFields = new Set(
		[...functionBody('apply_trip_plan_changes').matchAll(/v_change ->> '([a-z_]+)'/g)].map(
			(m) => m[1]
		)
	);
	// What the model is told to emit: the FIELDS list in the plan contract.
	const promptFields = new Set(
		between(chatbot, 'FIELDS — exactly these names, snake_case, never day/time/cost: ', '. NOTES:')
			.split(',')
			.map((field) => field.trim())
	);

	it('the contract lists every field the function reads, and nothing it does not', () => {
		expect([...sqlFields]).not.toHaveLength(0);
		expect([...promptFields]).not.toHaveLength(0);
		// A prompt field the function ignores is silently dropped from the plan.
		expect([...promptFields].filter((field) => !sqlFields.has(field))).toEqual([]);
		// A function field the prompt never mentions is a capability the model cannot use.
		expect([...sqlFields].filter((field) => !promptFields.has(field))).toEqual([]);
	});

	it('the contract keeps the chip schema out of the RPC schema', () => {
		// The trip chip uses day/time/cost; the RPC aborts the whole batch on them.
		for (const chipField of ['day', 'time', 'cost']) {
			expect(promptFields.has(chipField)).toBe(false);
			expect(sqlFields.has(chipField)).toBe(false);
		}
	});

	it('the add example in the contract uses only listed fields', () => {
		const example = between(chatbot, 'add example: ', '}.') + '}';
		const keys = Object.keys(JSON.parse(example.replace(/\\"/g, '"')));
		expect(keys.length).toBeGreaterThan(0);
		expect(keys.filter((key) => !promptFields.has(key))).toEqual([]);
	});
});

describe('trip chip contract: prompt ↔ client', () => {
	// What the prompt tells the model a chip's plan_items may carry.
	const promptFields = new Set(
		between(chatbot, 'keyed ', ')')
			.match(/"([a-z_]+)"/g)!
			.map((quoted) => quoted.replace(/"/g, ''))
	);
	// What the client type accepts, and what the accept handler reads (the
	// page-independent service every page's trip chip goes through).
	const typeFields = new Set(
		[...between(drawerStore, 'plan_items?: Array<{', '}>;').matchAll(/^\s*([a-z_]+)\??:/gm)].map(
			(m) => m[1]
		)
	);
	const handlerFields = new Set(
		[...tripSuggestionService.matchAll(/\bpi\.([a-z_]+)\b/g)].map((m) => m[1])
	);

	it('every field the prompt offers the chip is one the client type accepts', () => {
		expect([...promptFields]).not.toHaveLength(0);
		expect([...promptFields].filter((field) => !typeFields.has(field))).toEqual([]);
	});

	it('the accept handler reads only fields the client type accepts', () => {
		expect([...handlerFields].filter((field) => !typeFields.has(field))).toEqual([]);
	});

	it('the prompt field list and the handler agree', () => {
		// A field the prompt offers but the handler never forwards is lost on accept.
		expect([...promptFields].filter((field) => !handlerFields.has(field))).toEqual([]);
	});
});

describe('approval card contract: client ↔ RPCs', () => {
	// The procedures the approval card knows how to describe, and the
	// parameters it reads for each (assistant-confirmation.ts).
	const described: Array<[procedure: string, reads: string[]]> = [
		['apply-trip-plan-changes', ['trip_id', 'changes']],
		['create-trip', ['title', 'start_date', 'end_date']],
		['update-trip', ['id']],
		['approve-detected-trip', ['id']],
		['reject-detected-trip', ['id']],
		['add-want-to-visit', ['title']],
		['delete-want-to-visit', ['id']]
	];

	for (const [procedure, reads] of described) {
		it(`${procedure} accepts what the card reads from it`, () => {
			const inputs = rpcInputs(procedure);
			expect([...reads].filter((param) => !inputs.has(param))).toEqual([]);
		});

		it(`${procedure} is a write, so it must not declare @fluxbase:readonly`, () => {
			// A writer marked read-only would skip the confirmation gate.
			expect(rpcFile(procedure)).not.toMatch(/@fluxbase:readonly/);
		});
	}
});
