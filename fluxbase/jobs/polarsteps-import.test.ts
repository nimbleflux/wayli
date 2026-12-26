// The Polarsteps import job, run against an export and an in-memory database:
// what it writes for the journal on a first import, and what a re-import does
// to entries that are already there.
// Run: deno test --no-lock --sloppy-imports fluxbase/jobs/polarsteps-import.test.ts

import assert from 'node:assert/strict';
const { test } = await import('node:test');
import JSZip from 'npm:jszip@3.10.1';

const { handler } = await import('./polarsteps-import.ts');

const userId = 'user-1';

/** Noon UTC on a day, as a Unix timestamp. */
const at = (day: string, hour = 12) =>
	new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`).getTime() / 1000;

/** A Polarsteps export of one trip: three steps, two of them on the same day. No photos, no GPS. */
async function exportZip(): Promise<Blob> {
	const trip = {
		id: 7,
		uuid: 'trip-uuid-7',
		name: 'Japan',
		start_date: at('2026-03-01'),
		end_date: at('2026-03-07'),
		total_km: 0,
		cover_photo_path: '',
		timezone_id: 'Asia/Tokyo',
		all_steps: [
			{ id: 1, name: 'Tokyo', description: 'Arrived', start_time: at('2026-03-03'), end_time: null, slug: 'tokyo', uuid: 's1' },
			{ id: 2, name: 'Kyoto', description: '', start_time: at('2026-03-06', 9), end_time: null, slug: 'kyoto', uuid: 's2' },
			{ id: 3, name: 'Fushimi', description: '', start_time: at('2026-03-06', 18), end_time: null, slug: 'fushimi', uuid: 's3' }
		]
	};
	const zip = new JSZip();
	zip.file('trip/japan_7/trip.json', JSON.stringify(trip));
	return zip.generateAsync({ type: 'blob' });
}

type Row = Record<string, any>;

/** Reads a column of a row, also through a `column->>key` path. */
function read(row: Row, column: string): unknown {
	const [key, ...path] = column.split('->>');
	return path.reduce<unknown>((value, k) => (value as Row | null)?.[k], row[key]) ?? null;
}

let nextId = 0;

/** A table query that behaves like the pieces of the SDK the import uses. */
class FakeQuery {
	private readonly filters: Array<(row: Row) => boolean> = [];
	private take?: number;
	private sortOrder?: { column: string; ascending: boolean };

	constructor(
		private readonly rows: Row[],
		private readonly action: 'select' | 'insert' | 'update' | 'delete' = 'select',
		private readonly payload?: unknown
	) {}

	insert(payload: unknown) {
		return new FakeQuery(this.rows, 'insert', payload);
	}
	update(payload: unknown) {
		return new FakeQuery(this.rows, 'update', payload);
	}
	delete() {
		return new FakeQuery(this.rows, 'delete');
	}
	select() {
		return this;
	}
	eq(column: string, value: unknown) {
		this.filters.push((row) => read(row, column) === value);
		return this;
	}
	ilike(column: string, value: string) {
		const wanted = value.toLowerCase();
		this.filters.push((row) => String(read(row, column)).toLowerCase() === wanted);
		return this;
	}
	is(column: string, value: unknown) {
		return this.eq(column, value);
	}
	limit(take: number) {
		this.take = take;
		return this;
	}
	order(column: string, options?: { ascending?: boolean }) {
		this.sortOrder = { column, ascending: options?.ascending ?? true };
		return this;
	}
	single() {
		return this.run().then((result) =>
			result.data.length > 0
				? { data: result.data[0], error: null }
				: { data: null, error: { message: 'no rows' } }
		);
	}
	then(resolve: (value: unknown) => void, reject: (reason: unknown) => void) {
		return this.run().then(resolve, reject);
	}

	private matched(): Row[] {
		return this.rows.filter((row) => this.filters.every((matches) => matches(row)));
	}

	private async run(): Promise<{ data: Row[]; error: null }> {
		if (this.action === 'insert') {
			const inserted = (Array.isArray(this.payload) ? this.payload : [this.payload]).map((row) => ({
				id: `row-${++nextId}`,
				...(row as Row)
			}));
			this.rows.push(...inserted);
			return { data: inserted, error: null };
		}
		if (this.action === 'update') {
			for (const row of this.matched()) Object.assign(row, this.payload);
			return { data: this.matched(), error: null };
		}
		if (this.action === 'delete') {
			const gone = this.matched();
			for (const row of gone) this.rows.splice(this.rows.indexOf(row), 1);
			return { data: [], error: null };
		}
		let data = this.matched();
		if (this.sortOrder) {
			const { column, ascending } = this.sortOrder;
			data = [...data].sort((a, b) => String(read(a, column)).localeCompare(String(read(b, column))));
			if (!ascending) data.reverse();
		}
		return { data: this.take ? data.slice(0, this.take) : data, error: null };
	}
}

/** The Fluxbase client as the import sees it: tables, and the two buckets it touches. */
function fakeClient(zip: Blob) {
	const tables = new Map<string, Row[]>();
	return {
		rows: (table: string) => tables.get(table) ?? [],
		seed: (table: string, ...rows: Row[]) => tables.set(table, [...(tables.get(table) ?? []), ...rows]),
		from: (table: string) => {
			if (!tables.has(table)) tables.set(table, []);
			return new FakeQuery(tables.get(table)!);
		},
		storage: {
			from: (bucket: string) => ({
				download: async () =>
					bucket === 'temp-files' ? { data: zip, error: null } : { data: null, error: new Error('no such object') }
			})
		}
	};
}

const job = {
	getJobContext: () => ({ user: { id: userId }, payload: { storagePath: `${userId}/export.zip` } }),
	reportProgress: () => {}
} as any;

const runImport = (client: ReturnType<typeof fakeClient>) => handler(new Request('http://job'), client as any, client as any, job);

/** The trip's journal as (first day, last day, source step) tuples, in order. */
function journal(client: ReturnType<typeof fakeClient>) {
	return client
		.rows('trip_entries')
		.map((entry) => [entry.entry_date, entry.end_date, entry.source_id])
		.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
}

test('a first import writes entries that run from the previous step to their own day', async () => {
	const client = fakeClient(await exportZip());

	const result = await runImport(client);

	assert.equal(result.tripsImported, 1);
	assert.equal(result.entriesCreated, 2, 'the two steps of 6 March share one entry');
	assert.deepEqual(journal(client), [
		['2026-03-01', '2026-03-03', '1'],
		['2026-03-03', '2026-03-06', '2']
	]);
});

test('a re-import changes nothing', async () => {
	const client = fakeClient(await exportZip());
	await runImport(client);
	const before = JSON.stringify(client.rows('trip_entries'));

	const result = await runImport(client);

	assert.equal(result.tripsMerged, 1);
	assert.equal(result.tripsImported, 0);
	assert.equal(result.entriesCreated, 0);
	assert.equal(result.entriesUpdated, 0);
	assert.equal(JSON.stringify(client.rows('trip_entries')), before);
});

test('a re-import gives the entries of an earlier import their range instead of adding them', async () => {
	const client = fakeClient(await exportZip());
	// What an earlier Wayli version left: one entry per step, dated on the step's day.
	client.seed(
		'trips',
		{ id: 'trip-1', user_id: userId, title: 'Japan', start_date: '2026-03-01', end_date: '2026-03-07', metadata: { polarstepsUuid: 'trip-uuid-7' } }
	);
	client.seed(
		'trip_entries',
		{ id: 'old-1', trip_id: 'trip-1', entry_date: '2026-03-03', end_date: null, source: null, source_id: null, blocks: { v: 1, blocks: [] } },
		{ id: 'old-2', trip_id: 'trip-1', entry_date: '2026-03-06', end_date: null, source: null, source_id: null, blocks: null },
		{ id: 'old-3', trip_id: 'trip-1', entry_date: '2026-03-06', end_date: null, source: null, source_id: null, blocks: null }
	);

	const result = await runImport(client);

	assert.equal(result.tripsImported, 0, 'the trip is found by the id the export carries');
	assert.equal(result.entriesCreated, 0);
	assert.equal(result.entriesUpdated, 3);
	assert.deepEqual(
		client.rows('trip_entries').map((entry) => [entry.id, entry.entry_date, entry.end_date, entry.source_id]),
		[
			['old-1', '2026-03-01', '2026-03-03', '1'],
			['old-2', '2026-03-03', '2026-03-06', '2'],
			['old-3', '2026-03-06', '2026-03-06', '3']
		]
	);
	// The content the entries already had is not touched.
	assert.deepEqual(client.rows('trip_entries')[0].blocks, { v: 1, blocks: [] });
});

test('a trip renamed in Wayli is still found by the id the export carries', async () => {
	const client = fakeClient(await exportZip());
	client.seed(
		'trips',
		{ id: 'trip-1', user_id: userId, title: 'Spring in Asia', start_date: '2026-03-01', end_date: '2026-03-07', metadata: { polarstepsUuid: 'trip-uuid-7' } }
	);

	const result = await runImport(client);

	assert.equal(result.tripsMerged, 1);
	assert.equal(client.rows('trips').length, 1);
	assert.equal(client.rows('trips')[0].title, 'Spring in Asia');
});
