/**
 * Filling in coordinates for planned stops that only have an address.
 *
 * The map draws a day's stops from their coordinates; an itinerary that
 * arrives through the assistant's chip carries addresses, and not every
 * item gets coordinates from the model. This fills the gap on the plan
 * page: each address-only stop is geocoded once (Pelias) and the result is
 * persisted, so the fill is a one-time cost per stop and every later visit
 * — and every map — just has it.
 */

/** The slice of a plan item the fill needs. */
export interface GeocodeStop {
	id: string;
	location?: { lat: number; lng: number } | null;
	address?: string | null;
}

/** A stop with an address and no coordinates that has not been attempted yet. */
export function stopsNeedingGeocode(
	items: readonly GeocodeStop[],
	attempted: ReadonlySet<string>
): GeocodeStop[] {
	return items.filter(
		(item) => !attempted.has(item.id) && !item.location && !!item.address?.trim()
	);
}

export interface FillDeps {
	/** Forward geocode one address; null when nothing sensible came back. */
	geocode: (address: string) => Promise<{ lat: number; lng: number } | null>;
	/** Persist a stop's coordinates (best-effort per stop). */
	updateItem: (id: string, location: { lat: number; lng: number }) => Promise<void>;
	/** Breathe between requests so a long list does not hammer the geocoder. */
	delay?: (ms: number) => Promise<void>;
	/** Upper bound per pass; the rest keep their address-only stop. */
	max?: number;
	delayMs?: number;
}

export interface FilledStop {
	id: string;
	location: { lat: number; lng: number };
}

/**
 * Geocode and persist coordinates for the stops that need them. Sequential
 * (one geocoder request at a time), capped, and tolerant: a stop whose
 * geocode or save fails keeps its address-only form and leaves the queue.
 * Returns the stops that gained coordinates, in the order they were filled.
 */
export async function fillMissingLocations(
	items: readonly GeocodeStop[],
	attempted: Set<string>,
	deps: FillDeps
): Promise<FilledStop[]> {
	const queue = stopsNeedingGeocode(items, attempted).slice(0, deps.max ?? 12);
	const wait = deps.delay ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
	const filled: FilledStop[] = [];

	for (const stop of queue) {
		const address = stop.address!.trim();
		attempted.add(stop.id);
		let location: { lat: number; lng: number } | null = null;
		try {
			location = await deps.geocode(address);
		} catch {
			// geocoder unreachable — leave the stop address-only
		}
		if (!location) continue;
		try {
			await deps.updateItem(stop.id, location);
		} catch {
			// could not persist — the next visit fills it again
			continue;
		}
		filled.push({ id: stop.id, location });
		if (filled.length < queue.length && deps.delayMs) await wait(deps.delayMs);
	}
	return filled;
}
