import { describe, it, expect } from 'vitest';
import { dayColumns, dayGridClass } from './plan-grid';

describe('dayColumns', () => {
	it('gives every day its own column, up to seven', () => {
		expect([1, 2, 3, 4, 5, 6, 7].map(dayColumns)).toEqual([1, 2, 3, 4, 5, 6, 7]);
	});

	// Seven and then one leaves a single card alone on the second row.
	it('balances the rows instead of leaving one card alone', () => {
		expect(dayColumns(8)).toBe(4);
		expect(dayColumns(9)).toBe(5);
		expect(dayColumns(10)).toBe(5);
		expect(dayColumns(11)).toBe(6);
		expect(dayColumns(15)).toBe(5);
	});

	it('keeps seven columns when the rows stay balanced', () => {
		expect(dayColumns(13)).toBe(7);
		expect(dayColumns(14)).toBe(7);
		expect(dayColumns(21)).toBe(7);
	});

	it('treats unusable input as one day', () => {
		expect(dayColumns(0)).toBe(1);
		expect(dayColumns(-3)).toBe(1);
		expect(dayColumns(Number.NaN)).toBe(1);
		expect(dayColumns(2.9)).toBe(2);
	});
});

describe('dayGridClass', () => {
	it('folds to fewer columns on narrow screens and ends at the day count', () => {
		expect(dayGridClass(1)).toBe('grid-cols-1');
		expect(dayGridClass(4)).toBe('grid-cols-2 md:grid-cols-4');
		expect(dayGridClass(8)).toBe('grid-cols-2 md:grid-cols-4');
		expect(dayGridClass(14)).toContain('xl:grid-cols-7');
		// A four-day trip never gets seven narrow columns.
		expect(dayGridClass(5)).not.toContain('xl:grid-cols-7');
	});
});
