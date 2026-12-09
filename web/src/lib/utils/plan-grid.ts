/**
 * Grid for the trip plan's day cards.
 *
 * The number of columns follows the number of days, so that rows stay
 * balanced: eight days make two rows of four, not seven and one. Narrower
 * screens fold the same grid to fewer columns.
 */

/**
 * Columns for a number of days. Fewest rows first; among those, the fewest
 * empty cells; a tie leaves more columns. Never more than seven.
 */
export function dayColumns(days: number): number {
	const n = Math.max(1, Math.floor(days) || 1);
	let best = 1;
	let bestRows = Number.POSITIVE_INFINITY;
	let bestEmpty = Number.POSITIVE_INFINITY;
	for (let cols = Math.min(7, n); cols >= 1; cols--) {
		const rows = Math.ceil(n / cols);
		const empty = rows * cols - n;
		if (rows < bestRows || (rows === bestRows && empty <= bestEmpty)) {
			best = cols;
			bestRows = rows;
			bestEmpty = empty;
		}
	}
	return best;
}

/**
 * Tailwind classes for that grid. Every class name is written out in full so
 * that Tailwind's scanner can find it.
 */
export function dayGridClass(days: number): string {
	switch (dayColumns(days)) {
		case 1:
			return 'grid-cols-1';
		case 2:
			return 'grid-cols-2';
		case 3:
			return 'grid-cols-2 sm:grid-cols-3';
		case 4:
			return 'grid-cols-2 md:grid-cols-4';
		case 5:
			return 'grid-cols-2 sm:grid-cols-3 xl:grid-cols-5';
		case 6:
			return 'grid-cols-2 sm:grid-cols-3 xl:grid-cols-6';
		default:
			return 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-7';
	}
}
