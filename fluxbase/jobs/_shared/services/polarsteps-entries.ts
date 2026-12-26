/**
 * Journal entries of a Polarsteps import: the days an entry covers, and
 * which existing entry a step belongs to.
 *
 * An entry covers the stretch from the previous step's day (the trip's first
 * day for the first step) up to the step's own day. The own day never changes
 * for a step, so it is also how entries from an earlier import — which stored
 * only that day — are found again on a re-import.
 */

/** The value of trip_entries.source for entries this import manages. */
export const POLARSTEPS = 'polarsteps';

export interface ImportStep {
	id: number | string;
	start_time: number;
}

/** A trip entry as the import reads it back. */
export interface ImportedEntry {
	id: string;
	entry_date: string;
	end_date: string | null;
	source: string | null;
	source_id: string | null;
}

/** The days an entry covers, `start` through `end`, as YYYY-MM-DD. */
export interface EntrySpan {
	start: string;
	end: string;
}

/** A Unix timestamp as a calendar day. */
export function dateFromUnix(ts: number): string {
	return new Date(ts * 1000).toISOString().slice(0, 10);
}

/**
 * The span of every step, in the order the steps happened. A step's span
 * starts on the previous step's own day, so consecutive entries touch; the
 * first one starts on the trip's first day. A step dated before the trip
 * starts is a single day.
 */
export function stepSpans<T extends ImportStep>(
	steps: readonly T[],
	tripStart: string
): Array<{ step: T; span: EntrySpan }> {
	const ordered = [...steps].sort((a, b) => a.start_time - b.start_time);
	let previousDay: string | null = null;

	return ordered.map((step) => {
		const end = dateFromUnix(step.start_time);
		const start = previousDay ?? tripStart;
		previousDay = end;
		return { step, span: { start: start > end ? end : start, end } };
	});
}

/** The day an entry is about: its last day, for an import the step's own day. */
export function ownDay(entry: Pick<ImportedEntry, 'entry_date' | 'end_date'>): string {
	return entry.end_date ?? entry.entry_date;
}

export type StepMatch =
	/** The entry is this step's: bring it in line with the import. */
	| { kind: 'update'; entry: ImportedEntry }
	/** A step earlier on the same day owns the entry: attach photos, change nothing. */
	| { kind: 'share'; entry: ImportedEntry }
	/** Nothing holds this step yet. */
	| { kind: 'create' };

/**
 * Finds the entry of each step of one trip. Steps are handed over in the
 * order they happened (stepSpans keeps it); entries created along the way are
 * added, so a later step sees them.
 */
export class EntryMatcher {
	private readonly entries: ImportedEntry[];
	/** Entry id → the step that claimed it during this import. */
	private readonly claimed = new Map<string, string>();
	/** The steps this import consists of. */
	private readonly stepIds: Set<string>;

	constructor(entries: readonly ImportedEntry[], steps: readonly ImportStep[]) {
		this.entries = [...entries];
		this.stepIds = new Set(steps.map((step) => String(step.id)));
	}

	match(step: ImportStep, span: EntrySpan): StepMatch {
		const stepId = String(step.id);

		// What a previous import left behind, whatever was made of the entry since.
		const bySource = this.entries.find(
			(entry) => entry.source === POLARSTEPS && entry.source_id === stepId
		);
		if (bySource) {
			this.claimed.set(bySource.id, stepId);
			return { kind: 'update', entry: bySource };
		}

		const sameDay = this.entries.filter((entry) => ownDay(entry) === span.end);

		// An entry nobody claimed yet that is not another step's: one from
		// before the source was recorded, one whose step has since gone, or one
		// the user wrote on that day. It becomes this step's.
		const adoptable = sameDay.find(
			(entry) => !this.claimed.has(entry.id) && !this.isOtherStepsEntry(entry, stepId)
		);
		if (adoptable) {
			this.claimed.set(adoptable.id, stepId);
			return { kind: 'update', entry: adoptable };
		}

		// Steps share an entry when they happened on the same day. The entry
		// may still be waiting for its own step, which claims it later.
		if (sameDay.length > 0) return { kind: 'share', entry: sameDay[0] };

		return { kind: 'create' };
	}

	/** Whether an entry already belongs to a step of this import other than `stepId`. */
	private isOtherStepsEntry(entry: ImportedEntry, stepId: string): boolean {
		return entry.source === POLARSTEPS && entry.source_id !== stepId && this.stepIds.has(entry.source_id ?? '');
	}

	/** An entry this import just created for a step. */
	add(entry: ImportedEntry): void {
		this.entries.push(entry);
		this.claimed.set(entry.id, String(entry.source_id));
	}
}

/**
 * What to write to bring an entry in line with the step it belongs to. Empty
 * when there is nothing to change.
 */
export function entryPatch(
	entry: ImportedEntry,
	step: ImportStep,
	span: EntrySpan
): Partial<Pick<ImportedEntry, 'entry_date' | 'end_date' | 'source' | 'source_id'>> {
	const stepId = String(step.id);
	const patch: Partial<ImportedEntry> = {};
	if (entry.source !== POLARSTEPS) patch.source = POLARSTEPS;
	if (entry.source_id !== stepId) patch.source_id = stepId;
	if (entry.entry_date !== span.start || entry.end_date !== span.end) {
		patch.entry_date = span.start;
		patch.end_date = span.end;
	}
	return patch;
}
