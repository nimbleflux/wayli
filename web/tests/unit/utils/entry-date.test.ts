import { describe, expect, test } from 'vitest';
import { formatEntryDates } from '$lib/utils/entry-date';

describe('formatEntryDates', () => {
	test('a day is named in full', () => {
		expect(formatEntryDates({ entry_date: '2026-03-06' }, 'en-US')).toBe('Friday, March 6, 2026');
	});

	test('an end date equal to the day changes nothing', () => {
		expect(formatEntryDates({ entry_date: '2026-03-06', end_date: '2026-03-06' }, 'en-US')).toBe(
			'Friday, March 6, 2026'
		);
	});

	test('an entry over several days is a range that ends on its own day', () => {
		expect(formatEntryDates({ entry_date: '2026-03-03', end_date: '2026-03-06' }, 'en-US')).toBe(
			'Mar 3 – Friday, March 6, 2026'
		);
		expect(formatEntryDates({ entry_date: '2026-03-03', end_date: '2026-03-06' }, 'nl-NL')).toBe(
			'3 mrt – vrijdag 6 maart 2026'
		);
	});

	test('an end before the start is ignored, as is a date that does not parse', () => {
		expect(formatEntryDates({ entry_date: '2026-03-06', end_date: '2026-03-01' }, 'en-US')).toBe(
			'Friday, March 6, 2026'
		);
		expect(formatEntryDates({ entry_date: 'not a date' })).toBe('');
	});
});
