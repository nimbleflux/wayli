// The journal feed joins every entry with its trip and its media through two
// `in.(…)` filters. Both lists grow with the journal, and a URL with too many
// ids is refused before it reaches PostgREST, so they are asked for in
// batches (see mapIdBatches).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { listAllEntries } from '$lib/services/trip-entry.service';
import { MAX_IDS_PER_FILTER } from '$lib/utils/id-batches';

vi.mock('$lib/fluxbase', () => ({ fluxbase: { from: vi.fn() } }));
vi.mock('$lib/utils/inline-media', () => ({
	storageRefToUrl: (ref: string) => `https://files/${ref}`
}));

const { fluxbase } = await import('$lib/fluxbase');
const from = vi.mocked(fluxbase.from);

const uuid = (n: number) => `${n}`.padStart(8, '0') + '-0000-4000-8000-000000000000';

/** Every journal entry: 120 entries over 60 trips, two entries per trip. */
const entries = Array.from({ length: 120 }, (_, n) => ({
	id: uuid(n),
	trip_id: uuid(Math.floor(n / 2) + 1000),
	user_id: 'user-1',
	title: `Entry ${n}`,
	body: '',
	entry_date: '2026-01-01',
	cover_media_id: null,
	created_at: '',
	updated_at: ''
}));

/** The ids of every `in` filter, per table. */
const askedFor = { trips: [] as string[][], trip_media: [] as string[][] };

/** The answer of a joined table for the ids it was asked for. */
const rowsFor = (name: 'trips' | 'trip_media', ids: string[]) =>
	name === 'trips'
		? ids.map((id) => ({ id, title: `Trip ${id.slice(0, 4)}` }))
		: ids.flatMap((id) => [{ id: `${id}-m`, entry_id: id, thumbnail_path: `${id}.webp` }]);

/**
 * `.in(...)` ends the chain for every caller of a joined table, so it
 * answers right away: a promise that still carries the methods a caller may
 * tack on after it.
 */
function joinedTable(name: 'trips' | 'trip_media') {
	const query: Record<string, any> = { select: () => query, order: () => query };
	query.in = (_column: string, ids: string[]) => {
		askedFor[name].push(ids);
		const answer = Object.assign(Promise.resolve({ data: rowsFor(name, ids), error: null }), {
			select: () => answer,
			order: () => answer
		});
		return answer;
	};
	return query;
}

const tables = (name: string) =>
	name === 'trip_entries'
		? { select: () => ({ order: () => Promise.resolve({ data: entries, error: null }) }) }
		: joinedTable(name as 'trips' | 'trip_media');

beforeEach(() => {
	askedFor.trips = [];
	askedFor.trip_media = [];
	from.mockReset();
	from.mockImplementation(tables as typeof from);
});

describe('listAllEntries', () => {
	it('asks for trips and media in batches that fit in a request', async () => {
		await listAllEntries();

		for (const lists of Object.values(askedFor)) {
			expect(lists.length).toBeGreaterThan(1);
			for (const ids of lists) expect(ids.length).toBeLessThanOrEqual(MAX_IDS_PER_FILTER);
		}
		expect(askedFor.trips.flat()).toHaveLength(60);
		expect(askedFor.trip_media.flat()).toEqual(entries.map((entry) => entry.id));
	});

	it('still joins every entry, whichever batch it was in', async () => {
		const result = await listAllEntries();

		expect(result).toHaveLength(120);
		for (const entry of result) {
			expect(entry.trip_title).toBe(`Trip ${entry.trip_id.slice(0, 4)}`);
			expect(entry.cover_image_url).toBe(`https://files/${entry.id}.webp`);
		}
	});
});
