import { describe, expect, it, vi } from 'vitest';
import {
	fillMissingLocations,
	stopsNeedingGeocode,
	type GeocodeStop
} from '$lib/services/plan-geocode-fill.service';

const stop = (overrides: Partial<GeocodeStop> & { id: string }): GeocodeStop => ({
	location: null,
	address: null,
	...overrides
});

const noDelay = () => Promise.resolve();

describe('stopsNeedingGeocode', () => {
	it('selects address-only stops', () => {
		const items = [
			stop({ id: 'a', address: 'Louvre, Paris' }),
			stop({ id: 'b', address: 'Seine', location: { lat: 48.85, lng: 2.34 } }),
			stop({ id: 'c' }),
			stop({ id: 'd', address: '  ' })
		];
		expect(stopsNeedingGeocode(items, new Set()).map((s) => s.id)).toEqual(['a']);
	});

	it('skips stops already attempted, whatever the outcome was', () => {
		const items = [stop({ id: 'a', address: 'Louvre, Paris' })];
		expect(stopsNeedingGeocode(items, new Set(['a']))).toEqual([]);
	});
});

describe('fillMissingLocations', () => {
	it('geocodes and persists each selected stop, once per pass', async () => {
		const geocode = vi.fn(async (address: string) =>
			address.includes('Louvre') ? { lat: 48.8606, lng: 2.3376 } : null
		);
		const updateItem = vi.fn(async () => {});
		const attempted = new Set<string>();
		const items = [
			stop({ id: 'a', address: 'Louvre, Paris' }),
			stop({ id: 'b', address: 'Unfindable place' })
		];

		const filled = await fillMissingLocations(items, attempted, {
			geocode,
			updateItem,
			delay: noDelay
		});

		expect(filled).toEqual([{ id: 'a', location: { lat: 48.8606, lng: 2.3376 } }]);
		expect(geocode).toHaveBeenCalledTimes(2);
		expect(updateItem).toHaveBeenCalledOnce();
		// Both were attempted: the unfindable one is not asked for again.
		expect(attempted).toEqual(new Set(['a', 'b']));
	});

	it('caps the pass so a long itinerary cannot hammer the geocoder', async () => {
		const geocode = vi.fn(async () => ({ lat: 1, lng: 2 }));
		const updateItem = vi.fn(async () => {});
		const items = Array.from({ length: 30 }, (_, n) => stop({ id: `s${n}`, address: `St ${n}` }));

		await fillMissingLocations(items, new Set(), {
			geocode,
			updateItem,
			delay: noDelay,
			max: 5
		});

		expect(geocode).toHaveBeenCalledTimes(5);
		expect(updateItem).toHaveBeenCalledTimes(5);
	});

	it('a save that fails leaves the stop for the next visit', async () => {
		const geocode = vi.fn(async () => ({ lat: 1, lng: 2 }));
		const updateItem = vi.fn(async () => {
			throw new Error('network down');
		});

		const filled = await fillMissingLocations(
			[stop({ id: 'a', address: 'Louvre, Paris' })],
			new Set(),
			{ geocode, updateItem, delay: noDelay }
		);

		expect(filled).toEqual([]);
	});

	it('a geocoder that throws is not fatal', async () => {
		const geocode = vi.fn(async () => {
			throw new Error('pelias down');
		});
		const updateItem = vi.fn(async () => {});

		const filled = await fillMissingLocations(
			[stop({ id: 'a', address: 'Louvre, Paris' })],
			new Set(),
			{ geocode, updateItem, delay: noDelay }
		);

		expect(filled).toEqual([]);
		expect(updateItem).not.toHaveBeenCalled();
	});
});
