/**
 * Web search for the assistant: which provider it searches with, and how
 * that choice is stored.
 *
 * Fluxbase keeps one `web_search` tool integration per provider and gives the
 * assistant the one that is the default for the type. These helpers keep the
 * admin form and that rule in step, so the page does not need to know the
 * API's shapes or the server's tie-breaks.
 */

export type WebSearchProvider = 'tavily' | 'searxng';

/** A `web_search` integration as the admin API returns it (secrets masked). */
export interface WebSearchIntegration {
	id: string;
	provider: string;
	config: Record<string, string>;
	enabled: boolean;
	is_default: boolean;
	created_at: string;
	/** Set on the row the server derives from its environment. */
	read_only?: boolean;
}

export interface WebSearchProviderInfo {
	id: WebSearchProvider;
	/** The row name, which is unique across integrations. */
	name: string;
}

export const WEB_SEARCH_PROVIDERS: readonly WebSearchProviderInfo[] = [
	{ id: 'tavily', name: 'Tavily' },
	{ id: 'searxng', name: 'SearXNG' }
];

export const DEFAULT_TAVILY_BASE_URL = 'https://api.tavily.com';

export function isWebSearchProvider(value: unknown): value is WebSearchProvider {
	return WEB_SEARCH_PROVIDERS.some((provider) => provider.id === value);
}

/**
 * The integration the assistant searches with, in the server's own order:
 * the one configured in the environment, else the default, else the oldest
 * enabled one. Null when web search is not configured.
 */
export function resolveActiveWebSearch(
	integrations: readonly WebSearchIntegration[]
): WebSearchIntegration | null {
	const fromEnvironment = integrations.find((integration) => integration.read_only);
	if (fromEnvironment) return fromEnvironment;

	const enabled = integrations.filter((integration) => integration.enabled);
	const defaultRow = enabled.find((integration) => integration.is_default);
	if (defaultRow) return defaultRow;

	return enabled.toSorted((a, b) => a.created_at.localeCompare(b.created_at))[0] ?? null;
}

/** The stored, editable integration of a provider; null when it has none. */
export function findWebSearchIntegration(
	integrations: readonly WebSearchIntegration[],
	provider: WebSearchProvider
): WebSearchIntegration | null {
	return (
		integrations.find(
			(integration) => integration.provider === provider && !integration.read_only
		) ?? null
	);
}

export interface WebSearchFormValues {
	tavily: {
		/** The key as typed; empty keeps the stored one. */
		apiKey: string;
		baseUrl: string;
		depth: 'basic' | 'advanced';
		/** Whether the stored integration already holds a key. */
		hasStoredKey: boolean;
	};
	searxng: {
		/** Instance URL. */
		url: string;
		language: string;
	};
}

export type WebSearchConfigResult =
	| { config: Record<string, string>; messageKey?: undefined }
	| { config?: undefined; messageKey: string };

/**
 * The config to store for a provider's integration. An empty optional field
 * is stored as an empty string, which the server treats as "use the default"
 * — that way clearing a field clears it on the row too. `messageKey` names
 * the translation of what is missing from the form.
 */
export function buildWebSearchConfig(
	provider: WebSearchProvider,
	values: WebSearchFormValues
): WebSearchConfigResult {
	if (provider === 'tavily') {
		const apiKey = values.tavily.apiKey.trim();
		if (!apiKey && !values.tavily.hasStoredKey) {
			return { messageKey: 'serverAdmin.tavilyKeyRequired' };
		}
		const config: Record<string, string> = {
			base_url: values.tavily.baseUrl.trim() || DEFAULT_TAVILY_BASE_URL,
			default_depth: values.tavily.depth
		};
		if (apiKey) config.api_key = apiKey;
		return { config };
	}

	const url = values.searxng.url.trim();
	if (!url) return { messageKey: 'serverAdmin.searxngUrlRequired' };
	if (!/^https?:\/\/\S+$/i.test(url)) return { messageKey: 'serverAdmin.searxngUrlInvalid' };
	return {
		config: { base_url: url, language: values.searxng.language.trim() }
	};
}
