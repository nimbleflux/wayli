import { beforeEach, describe, expect, it, vi } from 'vitest';

// vi.mock is hoisted above every top-level binding, so the mock it returns
// has to be built inside vi.hoisted too.
const { invokeMock, fluxbase } = vi.hoisted(() => {
	const invoke = vi.fn();
	// The shape the service uses: fluxbase.rpc.invoke(name, params, options).
	const client = { rpc: { invoke: (...args: unknown[]) => invoke(...args) } };
	return { invokeMock: invoke, fluxbase: client };
});
vi.mock('$lib/fluxbase', () => ({ fluxbase }));

import {
	createTripFromSuggestion,
	createdTripOutcome,
	isTripCreateSuggestion
} from '$lib/services/trip-suggestion.service';
import type { PlanSuggestion } from '$lib/stores/ai-drawer';

const ok = (data: unknown) => ({ data, error: null });
const fail = (message: string) => ({ data: null, error: { message } });

const chip: PlanSuggestion = {
	target: 'trip',
	action: 'create',
	day: 0,
	title: 'Food weekend in Paris',
	type: 'trip',
	start_date: '2027-05-21',
	end_date: '2027-05-23',
	description: 'A food-focused weekend.',
	primary_city: 'Paris',
	plan_items: [
		{
			day: 1,
			title: 'Rue Montorgueil pastry',
			type: 'food',
			time: '16:00',
			address: 'Rue Montorgueil, Paris',
			cost: 20,
			currency: 'EUR'
		},
		{ day: 2, title: 'Marché des Enfants Rouges', type: 'food', time: '09:30' }
	]
};

describe('createTripFromSuggestion', () => {
	beforeEach(() => invokeMock.mockReset());

	it('creates the trip in the wayli namespace with the chip mapped to the RPC input', async () => {
		invokeMock.mockResolvedValue(ok({ id: 'trip-1' }));

		const created = await createTripFromSuggestion({ ...chip, plan_items: undefined });

		expect(invokeMock).toHaveBeenCalledTimes(1);
		const [name, params, options] = invokeMock.mock.calls[0];
		expect(name).toBe('create-trip');
		// Every Wayli procedure lives in this namespace; without the option the
		// call goes to /rpc/default/create-trip and 404s.
		expect(options).toEqual({ namespace: 'wayli' });
		expect(params).toEqual({
			title: 'Food weekend in Paris',
			start_date: '2027-05-21',
			end_date: '2027-05-23',
			description: 'A food-focused weekend.',
			primary_city: 'Paris'
		});
		expect(created).toEqual({ tripId: 'trip-1', planItemsSaved: 0, planItemsFailed: false });
	});

	it('saves the itinerary into the new trip in the same accept', async () => {
		invokeMock
			.mockResolvedValueOnce(ok({ id: 'trip-1' }))
			.mockResolvedValueOnce(ok([{ op: 'add', status: 'added' }]));

		const created = await createTripFromSuggestion(chip);

		expect(invokeMock).toHaveBeenCalledTimes(2);
		const [name, params, options] = invokeMock.mock.calls[1];
		expect(name).toBe('apply-trip-plan-changes');
		expect(options).toEqual({ namespace: 'wayli' });
		expect(params.trip_id).toBe('trip-1');
		// The chip's day/time/cost become the RPC's day_number/start_time/
		// cost_estimate: the batch is refused on the chip's names.
		expect(JSON.parse(params.changes)).toEqual([
			{
				op: 'add',
				title: 'Rue Montorgueil pastry',
				day_number: 1,
				type: 'food',
				start_time: '16:00',
				end_time: null,
				address: 'Rue Montorgueil, Paris',
				end_address: null,
				lat: null,
				lng: null,
				description: null,
				cost_estimate: 20,
				currency: 'EUR'
			},
			{
				op: 'add',
				title: 'Marché des Enfants Rouges',
				day_number: 2,
				type: 'food',
				start_time: '09:30',
				end_time: null,
				address: null,
				end_address: null,
				lat: null,
				lng: null,
				description: null,
				cost_estimate: null,
				currency: null
			}
		]);
		expect(created).toEqual({ tripId: 'trip-1', planItemsSaved: 2, planItemsFailed: false });
	});

	it('defaults the end date to the start date', async () => {
		invokeMock.mockResolvedValue(ok({ id: 'trip-1' }));
		await createTripFromSuggestion({ ...chip, end_date: undefined, plan_items: undefined });
		expect(invokeMock.mock.calls[0][1].end_date).toBe('2027-05-21');
	});

	it.each([
		['a row', { id: 'trip-9' }],
		['an array of rows', [{ id: 'trip-9' }]],
		['a wrapped result', { result: { id: 'trip-9' } }],
		['a wrapped array', { result: [{ id: 'trip-9' }] }]
	])('finds the trip id in %s', async (_shape, data) => {
		invokeMock.mockResolvedValueOnce(ok(data)).mockResolvedValueOnce(ok([]));
		const created = await createTripFromSuggestion(chip);
		expect(created.tripId).toBe('trip-9');
		expect(invokeMock.mock.calls[1][1].trip_id).toBe('trip-9');
	});

	it('keeps the trip when the itinerary cannot be saved', async () => {
		invokeMock
			.mockResolvedValueOnce(ok({ id: 'trip-1' }))
			.mockResolvedValueOnce(fail('change 1: bad'));
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

		const created = await createTripFromSuggestion(chip);

		expect(created).toEqual({ tripId: 'trip-1', planItemsSaved: 0, planItemsFailed: true });
		consoleError.mockRestore();
	});

	it('keeps the trip when the itinerary call throws', async () => {
		invokeMock
			.mockResolvedValueOnce(ok({ id: 'trip-1' }))
			.mockRejectedValueOnce(new Error('network'));
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

		const created = await createTripFromSuggestion(chip);

		expect(created.planItemsFailed).toBe(true);
		expect(created.tripId).toBe('trip-1');
		consoleError.mockRestore();
	});

	it('reports the itinerary as unsaved when create returned no id to save it into', async () => {
		invokeMock.mockResolvedValueOnce(ok([]));
		const created = await createTripFromSuggestion(chip);
		expect(invokeMock).toHaveBeenCalledTimes(1);
		expect(created).toEqual({ tripId: undefined, planItemsSaved: 0, planItemsFailed: true });
	});

	it('throws when the trip itself cannot be created', async () => {
		invokeMock.mockResolvedValueOnce(fail('forbidden'));
		await expect(createTripFromSuggestion(chip)).rejects.toEqual({ message: 'forbidden' });
		expect(invokeMock).toHaveBeenCalledTimes(1);
	});
});

it('coordinates the model knows ride along to the RPC', async () => {
	invokeMock
		.mockResolvedValueOnce(ok({ id: 'trip-2' }))
		.mockResolvedValueOnce(ok([{ op: 'add', status: 'added' }]));

	await createTripFromSuggestion({
		...chip,
		plan_items: [
			{
				day: 1,
				title: 'Louvre',
				address: 'Musée du Louvre, 75001 Paris',
				lat: 48.8606,
				lng: 2.3376
			},
			{ day: 2, title: 'Seine walk', address: 'Pont Neuf' }
		]
	});

	const changes = JSON.parse(invokeMock.mock.calls[1][1].changes);
	expect(changes[0]).toMatchObject({ title: 'Louvre', lat: 48.8606, lng: 2.3376 });
	expect(changes[1]).toMatchObject({ title: 'Seine walk', lat: null, lng: null });
});

describe('createdTripOutcome', () => {
	it('describes each outcome with the message the user should read', () => {
		expect(createdTripOutcome({ tripId: 't', planItemsSaved: 0, planItemsFailed: false })).toEqual({
			kind: 'success',
			key: 'travel.tripCreated'
		});
		expect(createdTripOutcome({ tripId: 't', planItemsSaved: 3, planItemsFailed: false })).toEqual({
			kind: 'success',
			key: 'travel.tripCreatedWithPlan',
			count: 3
		});
		// The trip exists without its itinerary: say so rather than celebrate.
		expect(createdTripOutcome({ tripId: 't', planItemsSaved: 0, planItemsFailed: true })).toEqual({
			kind: 'warning',
			key: 'travel.tripCreatedPlanFailed'
		});
	});
});

describe('isTripCreateSuggestion', () => {
	it('claims only the create chip', () => {
		expect(isTripCreateSuggestion({ target: 'trip', action: 'create', day: 0, title: 'x' })).toBe(
			true
		);
		expect(isTripCreateSuggestion({ target: 'trip', day: 0, title: 'x' })).toBe(true); // action defaults to create
		expect(isTripCreateSuggestion({ target: 'trip', action: 'update', day: 0, title: 'x' })).toBe(
			false
		);
		expect(isTripCreateSuggestion({ target: 'trip', action: 'approve', day: 0, title: 'x' })).toBe(
			false
		);
		expect(isTripCreateSuggestion({ target: 'plan_item', day: 0, title: 'x' })).toBe(false);
		expect(isTripCreateSuggestion({ day: 0, title: 'x' })).toBe(false); // defaults to plan_item
	});
});
