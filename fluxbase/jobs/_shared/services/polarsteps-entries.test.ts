// How a Polarsteps import dates its journal entries, and finds them again on
// a re-import. Run: deno test --no-lock fluxbase/jobs/_shared/services/polarsteps-entries.test.ts

import assert from 'node:assert/strict';
const { test } = await import('node:test');

const { EntryMatcher, entryPatch, stepSpans } = await import('./polarsteps-entries.ts');
type ImportedEntry = import('./polarsteps-entries.ts').ImportedEntry;
type StepMatch = import('./polarsteps-entries.ts').StepMatch;
type Step = import('./polarsteps-entries.ts').ImportStep;

/** A UTC hour of a day, as a Unix timestamp. */
const at = (day: string, hour = 12) =>
	new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`).getTime() / 1000;
const step = (id: number, day: string, hour = 12) => ({ id, start_time: at(day, hour) });

/** An entry as an earlier Wayli import left it: the step's day, nothing else. */
const legacy = (id: string, day: string): ImportedEntry => ({
	id,
	entry_date: day,
	end_date: null,
	source: null,
	source_id: null
});

/** An entry as this import writes it. */
const ranged = (id: string, start: string, end: string, stepId: number): ImportedEntry => ({
	id,
	entry_date: start,
	end_date: end,
	source: 'polarsteps',
	source_id: String(stepId)
});

/** The entry a match points at; fails the test when the step got none. */
function entryOf(match: StepMatch): ImportedEntry {
	assert.notEqual(match.kind, 'create', 'the step should have been matched to an entry');
	return (match as { entry: ImportedEntry }).entry;
}

test('an entry runs from the previous step to its own day; the first from the trip start', () => {
	const spans = stepSpans(
		[step(3, '2026-03-06', 18), step(1, '2026-03-03'), step(4, '2026-03-09'), step(2, '2026-03-06', 9)],
		'2026-03-01'
	);

	assert.deepEqual(
		spans.map(({ step: s, span }) => [s.id, span.start, span.end]),
		[
			[1, '2026-03-01', '2026-03-03'],
			[2, '2026-03-03', '2026-03-06'],
			[3, '2026-03-06', '2026-03-06'],
			[4, '2026-03-06', '2026-03-09']
		]
	);
});

test('a step dated before the trip starts is a single day', () => {
	const spans = stepSpans([step(1, '2026-02-27'), step(2, '2026-03-02')], '2026-03-01');

	assert.deepEqual(
		spans.map(({ span }) => span),
		[
			{ start: '2026-02-27', end: '2026-02-27' },
			{ start: '2026-02-27', end: '2026-03-02' }
		]
	);
});

test('a first import creates one entry per day; later steps of the day share it', () => {
	const steps = [step(1, '2026-03-03'), step(2, '2026-03-06', 9), step(3, '2026-03-06', 18)];
	const matcher = new EntryMatcher([], steps);

	const first = matcher.match(...spansOf(steps, 0));
	assert.equal(first.kind, 'create');
	matcher.add(ranged('e1', '2026-03-01', '2026-03-03', 1));

	const second = matcher.match(...spansOf(steps, 1));
	assert.equal(second.kind, 'create');
	matcher.add(ranged('e2', '2026-03-03', '2026-03-06', 2));

	const third = matcher.match(...spansOf(steps, 2));
	assert.deepEqual([third.kind, entryOf(third).id], ['share', 'e2']);
});

test('a re-import leaves the entries it wrote alone', () => {
	const steps = [step(1, '2026-03-03'), step(2, '2026-03-06')];
	const matcher = new EntryMatcher(
		[ranged('e1', '2026-03-01', '2026-03-03', 1), ranged('e2', '2026-03-03', '2026-03-06', 2)],
		steps
	);

	for (const [s, span] of [spansOf(steps, 0), spansOf(steps, 1)]) {
		const match = matcher.match(s, span);
		assert.equal(match.kind, 'update');
		assert.deepEqual(entryPatch(entryOf(match), s, span), {});
	}
});

test('a re-import finds an entry by its step, whatever was done to its dates', () => {
	const steps = [step(1, '2026-03-03')];
	const matcher = new EntryMatcher([ranged('e1', '2026-03-02', '2026-03-03', 1)], steps);

	const match = matcher.match(...spansOf(steps, 0));

	assert.equal(entryOf(match).id, 'e1');
	assert.deepEqual(entryPatch(entryOf(match), ...spansOf(steps, 0)), {
		entry_date: '2026-03-01',
		end_date: '2026-03-03'
	});
});

test('a re-import gives the entries of an earlier import their range, and adds none', () => {
	// What the user has: one entry per step, dated on the step's day.
	const steps = [step(1, '2026-03-03'), step(2, '2026-03-06', 9), step(3, '2026-03-06', 18), step(4, '2026-03-09')];
	const entries = [
		legacy('e1', '2026-03-03'),
		legacy('e2', '2026-03-06'),
		legacy('e3', '2026-03-06'),
		legacy('e4', '2026-03-09')
	];
	const matcher = new EntryMatcher(entries, steps);

	const written = spans(steps).map(({ step: s, span }) => {
		const entry = entryOf(matcher.match(s, span));
		const patch = entryPatch(entry, s, span);
		Object.assign(entry, patch);
		return [entry.id, patch];
	});

	assert.deepEqual(written, [
		['e1', { source: 'polarsteps', source_id: '1', entry_date: '2026-03-01', end_date: '2026-03-03' }],
		['e2', { source: 'polarsteps', source_id: '2', entry_date: '2026-03-03', end_date: '2026-03-06' }],
		['e3', { source: 'polarsteps', source_id: '3', entry_date: '2026-03-06', end_date: '2026-03-06' }],
		['e4', { source: 'polarsteps', source_id: '4', entry_date: '2026-03-06', end_date: '2026-03-09' }]
	]);
});

test('a day with one entry stays one entry, whichever order its steps come in', () => {
	// Both steps share a timestamp, so spans keep the order given here.
	const forwards = [step(2, '2026-03-06'), step(3, '2026-03-06')];
	const backwards = [step(3, '2026-03-06'), step(2, '2026-03-06')];

	// Either way the entry stays step 2's, untouched, and step 3 shares it.
	for (const order of [forwards, backwards]) {
		const matcher = new EntryMatcher([ranged('e2', '2026-03-03', '2026-03-06', 2)], order);
		const matches = new Map(
			spans(order).map(({ step: s, span }) => [s.id, matcher.match(s, span)] as const)
		);

		assert.equal(entryOf(matches.get(2)!).id, 'e2');
		assert.equal(entryOf(matches.get(3)!).id, 'e2');
		assert.deepEqual(
			[...matches.values()].map((match) => match.kind).sort(),
			['share', 'update']
		);
	}
});

test('an entry the user wrote on the day of a step is taken as that step\'s entry', () => {
	const steps = [step(7, '2026-03-06')];
	const matcher = new EntryMatcher([legacy('mine', '2026-03-06')], steps);

	const match = matcher.match(...spansOf(steps, 0));

	assert.deepEqual(entryPatch(entryOf(match), ...spansOf(steps, 0)), {
		source: 'polarsteps',
		source_id: '7',
		entry_date: '2026-03-01',
		end_date: '2026-03-06'
	});
});

test('a step that replaced an old one on the same day takes over its entry', () => {
	const steps = [step(100, '2026-03-06')];
	const matcher = new EntryMatcher([ranged('e-old', '2026-03-01', '2026-03-06', 99)], steps);

	const match = matcher.match(...spansOf(steps, 0));

	assert.equal(entryOf(match).id, 'e-old');
	assert.deepEqual(entryPatch(entryOf(match), ...spansOf(steps, 0)), { source_id: '100' });
});

/** The spans of steps since the trip start on 1 March. */
function spans(steps: Step[]) {
	return stepSpans(steps, '2026-03-01');
}

/** step and span of the n-th step, as match() takes them. */
function spansOf(steps: Step[], n: number): [Step, { start: string; end: string }] {
	const { step: s, span } = spans(steps)[n];
	return [s, span];
}
