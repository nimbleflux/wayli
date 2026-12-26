import { describe, expect, test, vi } from 'vitest';
import { MAX_IDS_PER_FILTER, mapIdBatches } from '$lib/utils/id-batches';

const uuid = (n: number) => `${n}`.padStart(8, '0') + '-0000-4000-8000-000000000000';

describe('mapIdBatches', () => {
	test('asks for at most 50 ids at a time', async () => {
		const ids = Array.from({ length: 120 }, (_, n) => uuid(n));
		const query = vi.fn(async (batch: string[]) => batch);

		const result = await mapIdBatches(ids, query);

		expect(query.mock.calls.map(([batch]) => batch.length)).toEqual([50, 50, 20]);
		expect(result).toEqual(ids);
	});

	test('a list that fits is one request, an empty one is none', async () => {
		const query = vi.fn(async (batch: string[]) => batch);

		await mapIdBatches([uuid(1), uuid(2)], query);
		expect(query).toHaveBeenCalledOnce();

		query.mockClear();
		await mapIdBatches([], query);
		expect(query).not.toHaveBeenCalled();
	});

	test('repeated ids are asked for once', async () => {
		const query = vi.fn(async (batch: string[]) => batch);

		const result = await mapIdBatches([uuid(1), uuid(2), uuid(1)], query);

		expect(query).toHaveBeenCalledWith([uuid(1), uuid(2)]);
		expect(result).toEqual([uuid(1), uuid(2)]);
	});

	test('a failing batch is not swallowed', async () => {
		const ids = Array.from({ length: MAX_IDS_PER_FILTER + 1 }, (_, n) => uuid(n));
		const query = vi
			.fn()
			.mockResolvedValueOnce([uuid(0)])
			.mockRejectedValueOnce(new Error('Request Header Fields Too Large'));

		await expect(mapIdBatches(ids, query)).rejects.toThrow('Request Header Fields Too Large');
	});
});
