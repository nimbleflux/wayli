// "Reject all" on the travel page sends every pending trip id in one
// `in.(…)` filter. With ~150 suggestions that URL is refused before it
// reaches PostgREST and the browser reports a blocked cross-origin request,
// so the ids now go out in batches (see mapIdBatches).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ServiceAdapter, type ServiceAdapterConfig } from '$lib/services/api/service-adapter';

const sdk = vi.hoisted(() => ({ getUser: vi.fn(), from: vi.fn() }));

vi.mock('$lib/fluxbase', () => ({
	fluxbase: { auth: { getUser: sdk.getUser }, from: sdk.from }
}));

const userId = 'user-1';
const uuid = (n: number) => `${n}`.padStart(8, '0') + '-0000-4000-8000-000000000000';
const manyIds = (count: number) => Array.from({ length: count }, (_, n) => uuid(n));

/**
 * A `trips` query that records each `in` filter and each `eq` filter, and
 * answers with a rejected row for every id asked for.
 */
function tripsTable(failForBatch: number[] = []) {
	const batches: string[][] = [];
	const eqFilters: unknown[][] = [];
	sdk.from.mockImplementation(() => {
		const query: Record<string, any> = {
			select: () => query,
			update: () => query
		};
		query.eq = (...args: unknown[]) => {
			eqFilters.push(args);
			return query;
		};
		// `.in(...)` ends the chain for every caller, so it answers right away:
		// a promise that still carries the methods a caller may tack on.
		query.in = (_column: string, ids: string[]) => {
			const index = batches.push(ids) - 1;
			const failed = failForBatch.includes(index);
			const answer = Object.assign(
				Promise.resolve(
					failed
						? { data: null, error: { message: 'Request Header Fields Too Large' } }
						: { data: ids.map((id) => ({ id, status: 'rejected' })), error: null }
				),
				{ select: () => answer }
			);
			return answer;
		};
		return query;
	});
	return { batches, eqFilters };
}

describe('rejectSuggestedTrips', () => {
	let adapter: ServiceAdapter;

	beforeEach(() => {
		vi.clearAllMocks();
		sdk.getUser.mockResolvedValue({ data: { user: { id: userId } }, error: null });
		adapter = new ServiceAdapter({ session: {} } as ServiceAdapterConfig);
	});

	it('rejects a long list in batches that fit in a request', async () => {
		const ids = manyIds(120);
		const { batches } = tripsTable();

		const { rejected } = await adapter.rejectSuggestedTrips(ids);

		expect(batches.map((batch) => batch.length)).toEqual([50, 50, 20]);
		expect(batches.flat()).toEqual(ids);
		expect(rejected).toHaveLength(120);
	});

	it('a short list is one request', async () => {
		const ids = manyIds(3);
		const { batches } = tripsTable();

		await adapter.rejectSuggestedTrips(ids);

		expect(batches).toEqual([ids]);
	});

	it('every batch is scoped to the signed-in user', async () => {
		const { batches, eqFilters } = tripsTable();

		await adapter.rejectSuggestedTrips(manyIds(60));

		expect(batches).toHaveLength(2);
		expect(eqFilters).toEqual([
			['user_id', userId],
			['user_id', userId]
		]);
	});

	it('a batch that fails is reported, not silently dropped', async () => {
		tripsTable([1]);

		await expect(adapter.rejectSuggestedTrips(manyIds(120))).rejects.toThrow(
			'Request Header Fields Too Large'
		);
	});
});
