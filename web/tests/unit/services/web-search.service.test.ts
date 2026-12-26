import { describe, expect, test } from 'vitest';
import {
	buildWebSearchConfig,
	findWebSearchIntegration,
	isWebSearchProvider,
	resolveActiveWebSearch,
	type WebSearchIntegration
} from '$lib/services/web-search.service';

const row = (overrides: Partial<WebSearchIntegration>): WebSearchIntegration => ({
	id: Math.random().toString(36).slice(2),
	provider: 'tavily',
	config: {},
	enabled: true,
	is_default: false,
	created_at: '2026-01-01T00:00:00Z',
	...overrides
});

const form = {
	tavily: {
		apiKey: '',
		baseUrl: 'https://api.tavily.com',
		depth: 'basic' as const,
		hasStoredKey: false
	},
	searxng: { url: 'http://searxng:8080', language: '' }
};

describe('resolveActiveWebSearch', () => {
	test('no integrations means no web search', () => {
		expect(resolveActiveWebSearch([])).toBeNull();
	});

	test('the default is used', () => {
		const tavily = row({ provider: 'tavily', is_default: true });
		const searxng = row({ provider: 'searxng' });
		expect(resolveActiveWebSearch([searxng, tavily])).toBe(tavily);
	});

	test('without a default, the oldest enabled integration is used', () => {
		const newer = row({ created_at: '2026-06-01T00:00:00Z' });
		const older = row({ provider: 'searxng', created_at: '2026-01-01T00:00:00Z' });
		expect(resolveActiveWebSearch([newer, older])).toBe(older);
	});

	test('a disabled default is skipped, even when it is the only default', () => {
		const disabled = row({ is_default: true, enabled: false });
		const enabled = row({ provider: 'searxng', enabled: true });
		expect(resolveActiveWebSearch([disabled, enabled])).toBe(enabled);
		expect(resolveActiveWebSearch([disabled])).toBeNull();
	});

	test('the integration from the environment wins over everything stored', () => {
		const fromEnvironment = row({ id: 'FROM_CONFIG', provider: 'searxng', read_only: true });
		const stored = row({ provider: 'tavily', is_default: true });
		expect(resolveActiveWebSearch([stored, fromEnvironment])).toBe(fromEnvironment);
	});
});

describe('findWebSearchIntegration', () => {
	test('finds the stored integration of a provider', () => {
		const searxng = row({ provider: 'searxng' });
		expect(findWebSearchIntegration([row({}), searxng], 'searxng')).toBe(searxng);
		expect(findWebSearchIntegration([row({}), searxng], 'tavily')).not.toBe(searxng);
	});

	test('the row from the environment is not one to edit', () => {
		const fromEnvironment = row({ id: 'FROM_CONFIG', read_only: true });
		expect(findWebSearchIntegration([fromEnvironment], 'tavily')).toBeNull();
	});

	test('unknown is not a provider', () => {
		expect(isWebSearchProvider('tavily')).toBe(true);
		expect(isWebSearchProvider('searxng')).toBe(true);
		expect(isWebSearchProvider('brave')).toBe(false);
		expect(isWebSearchProvider(undefined)).toBe(false);
	});
});

describe('buildWebSearchConfig', () => {
	test('a typed Tavily key is stored with it', () => {
		const built = buildWebSearchConfig('tavily', {
			...form,
			tavily: { ...form.tavily, apiKey: ' tvly-new ', depth: 'advanced' }
		});
		expect(built).toEqual({
			config: { base_url: 'https://api.tavily.com', default_depth: 'advanced', api_key: 'tvly-new' }
		});
	});

	test('an empty Tavily base URL falls back to the public API', () => {
		const built = buildWebSearchConfig('tavily', {
			...form,
			tavily: { ...form.tavily, baseUrl: '  ', hasStoredKey: true }
		});
		expect(built.config?.base_url).toBe('https://api.tavily.com');
		expect(built.config?.api_key).toBeUndefined();
	});

	test('Tavily needs a key the first time', () => {
		const built = buildWebSearchConfig('tavily', form);
		expect(built.config).toBeUndefined();
		expect(built.messageKey).toBe('serverAdmin.tavilyKeyRequired');
	});

	test('SearXNG stores the instance and the language, empty included', () => {
		const built = buildWebSearchConfig('searxng', {
			...form,
			searxng: { url: ' http://searxng:8080/ ', language: ' nl-NL ' }
		});
		expect(built).toEqual({ config: { base_url: 'http://searxng:8080/', language: 'nl-NL' } });
		expect(buildWebSearchConfig('searxng', form)).toEqual({
			config: { base_url: 'http://searxng:8080', language: '' }
		});
	});

	test('SearXNG needs an http(s) instance URL', () => {
		expect(
			buildWebSearchConfig('searxng', { ...form, searxng: { url: ' ', language: '' } }).messageKey
		).toBe('serverAdmin.searxngUrlRequired');
		expect(
			buildWebSearchConfig('searxng', { ...form, searxng: { url: 'searxng:8080', language: '' } })
				.messageKey
		).toBe('serverAdmin.searxngUrlInvalid');
	});
});
