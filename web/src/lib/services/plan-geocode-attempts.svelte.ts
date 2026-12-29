/**
 * Once-per-session memory for the plan page's background geocode fill: a
 * stop whose address was already looked up (successfully or not) is not
 * asked for again this session, whatever route the user takes back to the
 * page. Keyed by trip, grown on demand.
 */
const attempted = new Map<string, Set<string>>();

export function attemptedGeocodesFor(tripId: string): Set<string> {
	let set = attempted.get(tripId);
	if (!set) {
		set = new Set();
		attempted.set(tripId, set);
	}
	return set;
}
