import { describe, expect, it } from 'vitest';
import {
	confirmationItemLine,
	summarizeConfirmation,
	type ConfirmationItem
} from '$lib/services/assistant-confirmation';

const t = (key: string, params?: Record<string, string>): string => {
	if (key === 'ai.confirmDay') return `Day ${params?.day}`;
	const verbs: Record<string, string> = {
		'ai.confirmItemAdd': 'Add',
		'ai.confirmItemChange': 'Change',
		'ai.confirmItemRemove': 'Remove',
		'ai.confirmItemSet': 'Set',
		'ai.confirmItemRaw': 'Details'
	};
	return verbs[key] ?? key;
};

const line = (item: ConfirmationItem) => confirmationItemLine(item, t);

describe('summarizeConfirmation', () => {
	it('lists each change of a plan proposal (changes as the JSON string the model writes)', () => {
		const summary = summarizeConfirmation('invoke_rpc', {
			name: 'apply-trip-plan-changes',
			params: {
				trip_id: '22222222-2222-2222-2222-222222222222',
				changes: JSON.stringify([
					{
						op: 'add',
						day_number: 2,
						title: 'Dinner at Pastis',
						type: 'food',
						start_time: '19:00'
					},
					{ op: 'update', item_id: '33333333-3333-3333-3333-333333333333', start_time: '09:00' },
					{ op: 'delete', item_id: '44444444-4444-4444-4444-444444444444' }
				])
			}
		});

		expect(summary?.key).toBe('ai.confirmApplyPlan');
		expect(summary?.params).toEqual({});
		expect(summary?.items.map(line)).toEqual([
			'Add · Day 2 · 19:00 · Dinner at Pastis · (food)',
			'Change · 09:00 · #33333333',
			'Remove · #44444444'
		]);
	});

	it('accepts changes that already arrive as an array', () => {
		const summary = summarizeConfirmation('invoke_rpc', {
			name: 'apply-trip-plan-changes',
			params: { trip_id: 't', changes: [{ op: 'add', title: 'Louvre', day_number: 1 }] }
		});
		expect(summary?.items.map(line)).toEqual(['Add · Day 1 · Louvre']);
	});

	it('shows the raw call instead of a count it could not compute when the changes cannot be parsed', () => {
		const summary = summarizeConfirmation('invoke_rpc', {
			name: 'apply-trip-plan-changes',
			params: { trip_id: 't', changes: 'not json{{' }
		});
		expect(summary?.key).toBe('ai.confirmGenericCall');
		expect(summary?.params).toEqual({ name: 'apply-trip-plan-changes' });
		expect(summary?.items).toHaveLength(1);
		expect(summary?.items[0].verbKey).toBe('ai.confirmItemRaw');
		expect(summary?.items[0].title).toContain('trip_id');
	});

	it('describes a trip creation with its dates, defaulting the end to the start', () => {
		expect(
			summarizeConfirmation('invoke_rpc', {
				name: 'create-trip',
				params: { title: 'Paris weekend', start_date: '2027-05-21' }
			})
		).toEqual({
			key: 'ai.confirmCreateTrip',
			params: { title: 'Paris weekend', start: '2027-05-21', end: '2027-05-21' },
			items: []
		});
	});

	it('shows which fields a trip update sets', () => {
		const summary = summarizeConfirmation('invoke_rpc', {
			name: 'update-trip',
			params: {
				id: '22222222-2222-2222-2222-222222222222',
				title: 'Paris',
				start_date: '2027-05-22'
			}
		});
		expect(summary?.key).toBe('ai.confirmUpdateTrip');
		expect(summary?.params).toEqual({ id: '22222222' });
		expect(summary?.items.map(line)).toEqual([
			'Set · title = Paris',
			'Set · start_date = 2027-05-22'
		]);
	});

	it('shortens ids for single-object calls', () => {
		expect(
			summarizeConfirmation('invoke_rpc', {
				name: 'delete-want-to-visit',
				params: { id: 'aaaaaaaa-bbbb-cccc' }
			})
		).toEqual({ key: 'ai.confirmWishlistRemove', params: { id: 'aaaaaaaa' }, items: [] });
		expect(
			summarizeConfirmation('invoke_rpc', { name: 'approve-detected-trip', params: { id: 'x' } })
				?.key
		).toBe('ai.confirmApproveTrip');
	});

	it('shows the procedure and raw parameters for anything it does not know', () => {
		const summary = summarizeConfirmation('invoke_rpc', { name: 'some-new-rpc', params: { a: 1 } });
		expect(summary?.key).toBe('ai.confirmGenericCall');
		expect(summary?.params).toEqual({ name: 'some-new-rpc' });
		expect(summary?.items[0].title).toBe('{"a":1}');
	});

	it('describes function calls by function name', () => {
		const summary = summarizeConfirmation('invoke_function', {
			name: 'discover-places',
			body: { q: 'Paris' }
		});
		expect(summary?.params).toEqual({ name: 'discover-places' });
		expect(summary?.items[0].title).toBe('{"q":"Paris"}');
	});

	it('returns null when there is nothing to show', () => {
		expect(summarizeConfirmation('invoke_rpc', null)).toBeNull();
		expect(summarizeConfirmation('invoke_rpc', 'just a string')).toBeNull();
		expect(summarizeConfirmation('invoke_rpc', ['not', 'an', 'object'])).toBeNull();
	});

	it('never throws on model-produced garbage', () => {
		const odd = [
			{ name: 'apply-trip-plan-changes', params: { changes: 42 } },
			{ name: 'apply-trip-plan-changes', params: { changes: [{ op: 'add' }, 'junk', null] } },
			{
				name: 'apply-trip-plan-changes',
				params: { changes: [{ day_number: 'x', start_time: 7 }] }
			},
			{ name: 5, params: 'nope' },
			{ name: 'create-trip', params: { start_date: 3, title: {} } },
			{}
		];
		for (const args of odd) {
			expect(() => summarizeConfirmation('invoke_rpc', args)).not.toThrow();
		}
		// A change with no usable fields still yields a line, never a crash.
		expect(line({ verbKey: 'ai.confirmItemAdd' })).toBe('Add');
	});
});

describe('confirmationItemLine', () => {
	it('drops absent parts and keeps the id only when there is no title', () => {
		expect(line({ verbKey: 'ai.confirmItemChange', itemId: 'abc', title: 'Museum' })).toBe(
			'Change · Museum'
		);
		// The verb always leads; empty optional parts are dropped.
		expect(line({ verbKey: 'ai.confirmItemAdd', title: 'Walk', time: '' })).toBe('Add · Walk');
	});
});
