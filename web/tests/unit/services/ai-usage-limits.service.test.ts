import { describe, expect, test } from 'vitest';
import {
	chatbotUsageLimits,
	recordedUsageLimits,
	UNLIMITED
} from '$lib/services/ai-usage-limits.service';

describe('recordedUsageLimits', () => {
	test('nothing recorded is unlimited', () => {
		expect(recordedUsageLimits({})).toEqual(UNLIMITED);
		expect(recordedUsageLimits({ requests: undefined, tokens: null })).toEqual(UNLIMITED);
	});

	test('numbers and numeric strings are limits', () => {
		expect(recordedUsageLimits({ requests: 100, tokens: '200000' })).toEqual({
			requests: 100,
			tokens: 200000
		});
	});

	test('zero, negative, and unreadable values are off, not errors', () => {
		expect(recordedUsageLimits({ requests: 0, tokens: -5 })).toEqual(UNLIMITED);
		expect(recordedUsageLimits({ requests: 'soon', tokens: Number.NaN })).toEqual(UNLIMITED);
	});
});

describe('chatbotUsageLimits', () => {
	test('the limits a chatbot record enforces', () => {
		expect(chatbotUsageLimits({ daily_request_limit: 200, daily_token_budget: 100000 })).toEqual({
			requests: 200,
			tokens: 100000
		});
	});

	test('a missing limit is unlimited', () => {
		expect(chatbotUsageLimits({ daily_request_limit: null, daily_token_budget: null })).toEqual(
			UNLIMITED
		);
		expect(chatbotUsageLimits({})).toEqual(UNLIMITED);
	});
});
