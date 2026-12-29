/**
 * Creating a trip from an assistant suggestion, wherever the user accepts it.
 *
 * The trips page has its own accept handler (it also approves and updates
 * detected trips and refreshes its list), but the assistant offers the
 * trip-create chip on every page. This is the page-independent core both
 * use: create the trip, then save the itinerary the chip may carry, in one
 * accept — so a trip never starts life as an empty shell.
 */
import { fluxbase } from '$lib/fluxbase';
import type { PlanSuggestion } from '$lib/stores/ai-drawer';

/** Every Wayli procedure is synced into this namespace; omitting it 404s. */
const NAMESPACE = 'wayli';

export interface CreatedTrip {
	/** Undefined when the RPC returned no row; the trip may still exist. */
	tripId?: string;
	/** How many itinerary items were saved into the new trip. */
	planItemsSaved: number;
	/** True when the chip carried an itinerary that could not be saved. */
	planItemsFailed: boolean;
}

/** Unwrap the row an rpc.invoke returns: a row, an array of rows, or a wrapped result. */
function firstRow(data: unknown): Record<string, unknown> | undefined {
	const raw = data as unknown;
	if (Array.isArray(raw)) return raw[0] as Record<string, unknown> | undefined;
	if (raw && typeof raw === 'object' && 'result' in (raw as Record<string, unknown>)) {
		return firstRow((raw as { result: unknown }).result);
	}
	return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined;
}

/**
 * Create the trip a suggestion describes and save the itinerary it carries.
 *
 * The two steps are deliberately separate calls: if the itinerary fails the
 * trip is kept — it is real, and the itinerary is recoverable on the plan
 * page — so the result says what happened rather than throwing it all away.
 * Only a failed create-trip throws.
 */
export async function createTripFromSuggestion(item: PlanSuggestion): Promise<CreatedTrip> {
	const { data, error } = await fluxbase.rpc.invoke(
		'create-trip',
		{
			title: item.title,
			start_date: item.start_date,
			end_date: item.end_date || item.start_date,
			description: item.description || null,
			primary_city: item.primary_city || null
		},
		{ namespace: NAMESPACE }
	);
	if (error) throw error;

	const tripId = firstRow(data)?.id;
	const tripIdString = typeof tripId === 'string' ? tripId : undefined;
	const planItems = item.plan_items ?? [];
	if (!tripIdString || planItems.length === 0) {
		return { tripId: tripIdString, planItemsSaved: 0, planItemsFailed: planItems.length > 0 };
	}

	// The RPC's change shape: snake_case, the chip's camelCase left behind.
	// lat/lng ride along when the model knows them — apply-trip-plan-changes
	// validates and stores them, and a stop with coordinates is a stop the
	// map can draw.
	const changes = planItems.map((pi) => ({
		op: 'add',
		title: pi.title,
		day_number: pi.day,
		type: pi.type ?? null,
		start_time: pi.time ?? null,
		end_time: pi.end_time ?? null,
		address: pi.address ?? null,
		end_address: pi.end_address ?? null,
		lat: pi.lat ?? null,
		lng: pi.lng ?? null,
		description: pi.description ?? null,
		cost_estimate: pi.cost ?? null,
		currency: pi.currency ?? null
	}));
	try {
		const { error: planError } = await fluxbase.rpc.invoke(
			'apply-trip-plan-changes',
			{ trip_id: tripIdString, changes: JSON.stringify(changes) },
			{ namespace: NAMESPACE }
		);
		if (planError) throw planError;
	} catch (err) {
		console.error('AI trip itinerary failed:', err);
		return { tripId: tripIdString, planItemsSaved: 0, planItemsFailed: true };
	}
	return { tripId: tripIdString, planItemsSaved: changes.length, planItemsFailed: false };
}

/**
 * Whether a suggestion is the trip-create chip. Creating a trip needs no
 * page, so the assistant offers this chip everywhere and the drawer accepts
 * it everywhere; the other trip actions (update, approve, reject) need the
 * trips page's list and keep their page-bound handler.
 */
export function isTripCreateSuggestion(item: PlanSuggestion): boolean {
	return item.target === 'trip' && (item.action ?? 'create') === 'create';
}

export interface CreatedTripOutcome {
	kind: 'success' | 'warning';
	/** i18n key describing what happened. */
	key: string;
	/** Number of itinerary items saved, when the message names a count. */
	count?: number;
}

/**
 * What to tell the user after accepting a trip chip. One policy for every
 * caller: the trip was created, and either its itinerary was saved, or —
 * worth a warning, since the trip exists without it — it was not.
 */
export function createdTripOutcome(created: CreatedTrip): CreatedTripOutcome {
	if (created.planItemsFailed) return { kind: 'warning', key: 'travel.tripCreatedPlanFailed' };
	if (created.planItemsSaved > 0) {
		return { kind: 'success', key: 'travel.tripCreatedWithPlan', count: created.planItemsSaved };
	}
	return { kind: 'success', key: 'travel.tripCreated' };
}
