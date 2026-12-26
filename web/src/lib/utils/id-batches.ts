/**
 * Ids travel in the query string of an `in.(…)` filter, and a URL with too
 * many of them never reaches PostgREST: the server answers "Request Header
 * Fields Too Large" or drops the connection, which the browser reports as a
 * blocked cross-origin request with no status. Rejecting all of a batch of
 * ~150 suggested trips went over that limit.
 */
export const MAX_IDS_PER_FILTER = 50;

/**
 * Run `query` once per batch of ids and concatenate what the batches
 * return. Repeated ids are asked for once; the order of the ids is kept.
 */
export async function mapIdBatches<T>(
	ids: readonly string[],
	query: (batch: string[]) => Promise<T[]>
): Promise<T[]> {
	const unique = [...new Set(ids)];
	const results: T[][] = [];
	for (let i = 0; i < unique.length; i += MAX_IDS_PER_FILTER) {
		// eslint-disable-next-line no-await-in-loop -- one request at a time keeps the order of what comes back
		results.push(await query(unique.slice(i, i + MAX_IDS_PER_FILTER)));
	}
	return results.flat();
}
