/**
 * Usage limits of the assistant: a daily cap per user on requests and on
 * tokens, enforced by Fluxbase on the chatbot record. Zero means unlimited.
 *
 * The admin's choice is recorded in the `wayli.ai.daily_*` app settings and
 * pushed to the chatbot record. The record is what gets enforced, so the two
 * are reconciled when they drift; the settings are what the admin meant.
 */

export interface UsageLimits {
	requests: number;
	tokens: number;
}

export const UNLIMITED: UsageLimits = { requests: 0, tokens: 0 };

/**
 * The limits the admin chose, as recorded in the app settings. A limit that
 * was never recorded, or cannot be read, is off.
 */
export function recordedUsageLimits(recorded: {
	requests?: unknown;
	tokens?: unknown;
}): UsageLimits {
	return { requests: toLimit(recorded.requests), tokens: toLimit(recorded.tokens) };
}

/** The limits a chatbot record enforces. A missing field is unlimited. */
export function chatbotUsageLimits(chatbot: {
	daily_request_limit?: number | null;
	daily_token_budget?: number | null;
}): UsageLimits {
	return {
		requests: toLimit(chatbot.daily_request_limit),
		tokens: toLimit(chatbot.daily_token_budget)
	};
}

function toLimit(value: unknown): number {
	const limit = typeof value === 'number' ? value : Number(value);
	return Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
}
