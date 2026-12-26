/**
 * The date line of a journal entry: the day itself, or the first and the last
 * day when the entry covers several. An import dates each entry from the
 * previous one to its own day.
 */
export interface EntryDates {
	entry_date: string;
	end_date?: string | null;
}

export function formatEntryDates(entry: EntryDates, locale?: string): string {
	const start = new Date(entry.entry_date);
	if (Number.isNaN(start.getTime())) return '';
	const wholeDay = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' } as const;

	const end = entry.end_date ? new Date(entry.end_date) : start;
	if (Number.isNaN(end.getTime()) || end <= start) {
		return start.toLocaleDateString(locale, wholeDay);
	}
	return `${start.toLocaleDateString(locale, { month: 'short', day: 'numeric' })} – ${end.toLocaleDateString(locale, wholeDay)}`;
}
