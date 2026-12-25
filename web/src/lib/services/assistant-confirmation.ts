/**
 * What an approval card shows about a call the assistant wants to run.
 *
 * A confirmation_required event (Fluxbase ≥ 2026.12.4, chatbot
 * `@fluxbase:confirm-actions`) names the tool and carries the arguments the
 * model wrote. "invoke_rpc" on its own says nothing a user can approve, so
 * this turns the known Wayli write calls into a headline plus one line per
 * concrete change — for a plan proposal, the items about to be saved.
 *
 * Everything here parses model-produced JSON: it never throws, and anything
 * it does not recognise degrades to the raw arguments rather than to an
 * empty card.
 */

export interface ConfirmationItem {
	/** i18n key for the verb: ai.confirmItemAdd | ai.confirmItemChange | ai.confirmItemRemove */
	verbKey: string;
	day?: number;
	time?: string;
	title?: string;
	type?: string;
	/** Shortened id for changes to an existing item, when that is all the call says. */
	itemId?: string;
}

export interface ConfirmationSummary {
	/** i18n key for the headline action. */
	key: string;
	params: Record<string, string>;
	/** One entry per concrete change; empty for single-object calls. */
	items: ConfirmationItem[];
}

type Args = Record<string, unknown>;

const SHORT_ID_LENGTH = 8;

function str(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function int(value: unknown): number | undefined {
	const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
	return Number.isInteger(n) && n >= 1 ? n : undefined;
}

function record(value: unknown): Args | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? (value as Args)
		: undefined;
}

function isRecord(value: unknown): value is Args {
	return record(value) !== undefined;
}

function shortId(id: unknown): string {
	const value = str(id) ?? '';
	return value.length > SHORT_ID_LENGTH ? value.slice(0, SHORT_ID_LENGTH) : value;
}

/** The RPC's `changes` arrives as the model wrote it: a JSON-array string, or already an array. */
function parseChanges(value: unknown): Args[] {
	let raw: unknown = value;
	if (typeof raw === 'string') {
		try {
			raw = JSON.parse(raw);
		} catch {
			return [];
		}
	}
	return Array.isArray(raw) ? raw.filter(isRecord) : [];
}

function planChange(change: Args): ConfirmationItem {
	const op = str(change.op);
	const shared = {
		day: int(change.day_number),
		time: str(change.start_time),
		title: str(change.title),
		type: str(change.type)
	};
	if (op === 'update') {
		// An update names the item it edits; only the fields it changes ride along.
		return {
			verbKey: 'ai.confirmItemChange',
			itemId: shortId(change.item_id),
			day: shared.day,
			time: shared.time,
			title: shared.title
		};
	}
	if (op === 'delete') {
		return {
			verbKey: 'ai.confirmItemRemove',
			itemId: shortId(change.item_id),
			title: shared.title
		};
	}
	return { verbKey: 'ai.confirmItemAdd', ...shared };
}

function rawArgsItem(args: Args): ConfirmationItem {
	return { verbKey: 'ai.confirmItemRaw', title: JSON.stringify(args, null, 0).slice(0, 200) };
}

/**
 * Summarises a proposed call. Returns null when there are no arguments to
 * show, in which case the card falls back to the tool name alone.
 */
export function summarizeConfirmation(
	toolName: string | undefined,
	args: unknown
): ConfirmationSummary | null {
	const a = record(args);
	if (!a) return null;

	// invoke_rpc: { name, namespace?, params }. The procedure name is what
	// the user is really being asked about, so it drives the headline.
	if (toolName === 'invoke_rpc' || a.procedure !== undefined) {
		const procedure = str(a.name) ?? str(a.procedure) ?? '';
		const params = record(a.params) ?? {};
		const genericCall = (): ConfirmationSummary => ({
			key: 'ai.confirmGenericCall',
			params: { name: procedure || (toolName ?? '…') },
			items: [rawArgsItem(params)]
		});
		switch (procedure) {
			case 'apply-trip-plan-changes': {
				const items = parseChanges(params.changes).map(planChange);
				if (items.length === 0) {
					// Nothing parseable: do not headline a count that could not
					// be computed; show the call and its raw parameters instead.
					return genericCall();
				}
				// No count in the headline: the list below shows the changes, and
				// most locales pluralise a count the sentence would have to agree with.
				return { key: 'ai.confirmApplyPlan', params: {}, items };
			}
			case 'create-trip': {
				const start = str(params.start_date) ?? '…';
				return {
					key: 'ai.confirmCreateTrip',
					params: {
						title: str(params.title) ?? '…',
						start,
						end: str(params.end_date) ?? start
					},
					items: []
				};
			}
			case 'update-trip': {
				// Which fields the call sets is the whole content of this
				// change, so each one gets a line: "Set · start_date = …".
				const changed = Object.entries(params).filter(
					([field, value]) => field !== 'id' && str(value) !== undefined
				);
				return {
					key: 'ai.confirmUpdateTrip',
					params: { id: shortId(params.id) },
					items: changed.map(([field, value]) => ({
						verbKey: 'ai.confirmItemSet',
						title: `${field} = ${str(value)}`
					}))
				};
			}
			case 'approve-detected-trip':
				return { key: 'ai.confirmApproveTrip', params: { id: shortId(params.id) }, items: [] };
			case 'reject-detected-trip':
				return { key: 'ai.confirmRejectTrip', params: { id: shortId(params.id) }, items: [] };
			case 'add-want-to-visit':
				return {
					key: 'ai.confirmWishlistAdd',
					params: { title: str(params.title) ?? '…' },
					items: []
				};
			case 'delete-want-to-visit':
				return { key: 'ai.confirmWishlistRemove', params: { id: shortId(params.id) }, items: [] };
			default:
				return genericCall();
		}
	}

	if (toolName === 'invoke_function') {
		return {
			key: 'ai.confirmGenericCall',
			params: { name: str(a.name) ?? toolName },
			items: [rawArgsItem(record(a.body) ?? a)]
		};
	}
	return {
		key: 'ai.confirmGenericCall',
		params: { name: toolName ?? '…' },
		items: [rawArgsItem(a)]
	};
}

/**
 * The one line an approval card prints for an item. `t` is the app's
 * translator; parts are joined with a middle dot and absent parts dropped.
 */
export function confirmationItemLine(
	item: ConfirmationItem,
	t: (key: string, params?: Record<string, string>) => string
): string {
	const parts = [
		t(item.verbKey),
		item.day !== undefined ? t('ai.confirmDay', { day: String(item.day) }) : undefined,
		item.time,
		item.title,
		// An item that is only addressed by id shows that id; one with a
		// title does not need it.
		item.title === undefined && item.itemId ? `#${item.itemId}` : undefined,
		item.type ? `(${item.type})` : undefined
	].filter((part): part is string => part !== undefined && part !== '');
	return parts.join(' · ');
}
