// Unit tests for chat-error.ts: which banner a failed assistant turn gets,
// and whether Retry is offered. The two causes come from production logs.

import { describe, it, expect } from 'vitest';
import { describeChatError } from './chat-error';

const toolsRefused =
	'openai returned status 400: {\n  "error": {\n    "message": "Function tools with reasoning_effort are not supported for gpt-6.2-sol in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to \'none\'.",\n    "type": "invalid_request_error",\n    "param": "reasoning_effort",\n    "code": null\n  }\n}';
const noCredits =
	'openai returned status 429: {\n    "error": {\n        "message": "You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.",\n        "type": "insufficient_quota",\n    ';

describe('describeChatError', () => {
	it('reads the provider message out of an admin cause', () => {
		const view = describeChatError('STREAM_ERROR', toolsRefused);

		expect(view.kind).toBe('generation');
		expect(view.reason).toBe(
			"Function tools with reasoning_effort are not supported for gpt-6.2-sol in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'."
		);
		expect(view.canRetry).toBe(false);
	});

	it('tells an account out of credit from a rate limit', () => {
		expect(describeChatError('STREAM_ERROR', noCredits).canRetry).toBe(false);
		expect(
			describeChatError('STREAM_ERROR', 'openai returned status 429: rate limit exceeded').canRetry
		).toBe(true);
	});

	it('offers Retry to a user who gets no cause', () => {
		const view = describeChatError('STREAM_ERROR', undefined);

		expect(view).toEqual({ kind: 'generation', reason: null, canRetry: true });
	});

	it('offers Retry after a failure on the provider side', () => {
		const view = describeChatError('STREAM_ERROR', 'context deadline exceeded');

		expect(view.reason).toBe('context deadline exceeded');
		expect(view.canRetry).toBe(true);
	});

	it('keeps the server rate limit ahead of the stream error', () => {
		expect(describeChatError('RATE_LIMITED')).toEqual({
			kind: 'rate_limited',
			reason: null,
			canRetry: true
		});
		expect(describeChatError('DAILY_LIMIT')).toEqual({
			kind: 'quota',
			reason: null,
			canRetry: false
		});
	});

	it('shows an admin the cause of a provider that cannot be built', () => {
		const view = describeChatError('PROVIDER_ERROR', 'openai: api_key is required');

		expect(view.kind).toBe('config');
		expect(view.reason).toBe('openai: api_key is required');
		expect(view.canRetry).toBe(false);
	});

	it('treats any other code as a connection problem', () => {
		expect(describeChatError(undefined)).toEqual({ kind: 'network', reason: null, canRetry: true });
	});
});
