// Decides how a failed assistant turn is shown, from the server's error code
// and, for instance admins, the cause the server attaches to it. Pure, so the
// branches are unit-tested without a WebSocket.

export type ChatErrorKind = 'rate_limited' | 'quota' | 'config' | 'generation' | 'network';

export interface ChatErrorView {
	kind: ChatErrorKind;
	// The cause in the provider's words. Only instance admins receive it.
	reason: string | null;
	// False when sending the same message again fails the same way.
	canRetry: boolean;
}

// A request the provider refused, a key it does not accept, an account out of
// credit: none of these change on a second attempt.
const PERMANENT = [
	/status 400\b/,
	/status 40[13]\b/,
	/invalid_request_error/,
	/insufficient_quota/,
	/no credits remaining/i,
	/incorrect api key/i
];

// A provider's error usually carries its JSON body, and the message inside is
// the part worth reading.
function messageFromBody(cause: string): string | null {
	const match = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(cause);
	if (!match) return null;
	try {
		// Resolves the \" and \n the body was escaped with.
		return JSON.parse(`"${match[1]}"`) as string;
	} catch {
		return match[1];
	}
}

export function describeChatError(
	code: string | null | undefined,
	detail: string | null | undefined
): ChatErrorView {
	const c = (code ?? '').toLowerCase();
	const cause = detail?.trim() || null;

	if (c.includes('rate') || c === '429') {
		return { kind: 'rate_limited', reason: null, canRetry: true };
	}
	if (c.includes('quota') || c.includes('daily') || c.includes('limit')) {
		return { kind: 'quota', reason: null, canRetry: false };
	}
	if (c.includes('config') || c.includes('provider') || c.includes('not_configured')) {
		return { kind: 'config', reason: cause, canRetry: false };
	}
	if (c === 'stream_error') {
		return {
			kind: 'generation',
			reason: cause ? (messageFromBody(cause) ?? cause) : null,
			canRetry: !cause || !PERMANENT.some((pattern) => pattern.test(cause))
		};
	}
	return { kind: 'network', reason: cause, canRetry: true };
}
