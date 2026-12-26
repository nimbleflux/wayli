// Server admin settings, web search and usage limits. The page is where the
// provider choice is made: saving one stores its integration and makes it the
// default the assistant searches with.

import { render, fireEvent, waitFor } from '@testing-library/svelte';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import SettingsPage from '$routes/(user)/dashboard/server-admin-settings/+page.svelte?client';

const sdk = vi.hoisted(() => ({
	listIntegrations: vi.fn(),
	createIntegration: vi.fn(),
	updateIntegration: vi.fn(),
	testIntegration: vi.fn(),
	listChatbots: vi.fn(),
	updateChatbot: vi.fn(),
	updateCustomSetting: vi.fn(),
	toastError: vi.fn(),
	// Anything the page asks of the SDK that this test does not care about
	// resolves to an empty, successful answer.
	lax: () => vi.fn().mockResolvedValue({ data: null, error: null })
}));

vi.mock('$lib/i18n', async () => {
	const { readable } = await import('svelte/store');
	return {
		translate: readable((key: string, params?: Record<string, string>) =>
			params ? `${key} ${JSON.stringify(params)}` : key
		)
	} as any;
});

vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: sdk.toastError, warning: vi.fn(), info: vi.fn() }
}));

vi.mock('$lib/stores/auth', () => ({
	sessionStore: {
		subscribe: (fn: any) => {
			fn({ user: { id: 'admin-1', email: 'admin@example.com' }, access_token: 'token' });
			return () => {};
		}
	}
}));

vi.mock('$lib/fluxbase', () => ({
	fluxbase: {
		admin: {
			ai: {
				listIntegrations: sdk.listIntegrations,
				createIntegration: sdk.createIntegration,
				updateIntegration: sdk.updateIntegration,
				testIntegration: sdk.testIntegration,
				listChatbots: sdk.listChatbots,
				updateChatbot: sdk.updateChatbot
			},
			oauth: {
				authSettings: { get: sdk.lax() },
				providers: { listProviders: vi.fn().mockResolvedValue([]) }
			},
			settings: { app: { setSetting: sdk.lax() } },
			storage: { listBuckets: vi.fn().mockResolvedValue({ data: [] }), createBucket: sdk.lax() }
		},
		from: vi.fn(() => ({
			select: () => ({ not: () => Promise.resolve({ data: null, error: null }) })
		}))
	}
}));

const state = vi.hoisted(() => ({ custom: {} as Record<string, unknown> }));

vi.mock('$lib/services/api/service-adapter', () => ({
	ServiceAdapter: class {
		getAllSettings = () =>
			Promise.resolve({ app: { ai: { enabled: true } }, custom: state.custom, secrets: {} });
		updateCustomSetting = sdk.updateCustomSetting;
		updateAppSetting = sdk.lax();
		getAdminUsers = () => Promise.resolve({ data: { users: [], pagination: { total: 0 } } });
	}
}));

const integration = (overrides: Record<string, unknown>) => ({
	id: overrides.provider as string,
	provider: 'tavily',
	integration_type: 'web_search',
	config: {},
	enabled: true,
	is_default: false,
	created_at: '2026-01-01T00:00:00Z',
	...overrides
});

const assistant = (daily_request_limit: number, daily_token_budget: number) => [
	{ id: 'chatbot-1', name: 'wayli-assistant', daily_request_limit, daily_token_budget }
];

async function mountPage() {
	const view = render(SettingsPage);
	await waitFor(() => expect(sdk.listIntegrations).toHaveBeenCalled());
	await waitFor(() => expect(view.getByText('serverAdmin.webSearchTitle')).toBeTruthy());
	return view;
}

const select = (container: HTMLElement) =>
	container.querySelector('#web-search-provider') as HTMLSelectElement;

/** The web search card: the block that holds the provider select. */
const webSearchCard = (container: HTMLElement) =>
	select(container).closest('.rounded-xl') as HTMLElement;

/** The save button of the web search card; other cards say the same. */
const saveButton = (container: HTMLElement) =>
	[...webSearchCard(container).querySelectorAll('button')].find(
		(button) => button.textContent?.trim() === 'serverAdmin.saveSettings'
	) as HTMLButtonElement;

describe('server admin settings: web search', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		state.custom = {};
		sdk.listChatbots.mockResolvedValue({ data: [] });
	});

	it('offers Tavily and SearXNG, and names the provider in use', async () => {
		sdk.listIntegrations.mockResolvedValue({
			data: [integration({ id: 'tavily-1', provider: 'tavily', is_default: true })]
		});

		const { container, getByText } = await mountPage();

		expect([...select(container).options].map((option) => option.value)).toEqual([
			'tavily',
			'searxng'
		]);
		expect(getByText('serverAdmin.webSearchActive {"provider":"Tavily"}')).toBeTruthy();
		expect(container.querySelector('#tavily-api-key')).toBeTruthy();
		expect(container.querySelector('#searxng-url')).toBeNull();
	});

	it('stores a SearXNG instance as the default the assistant uses', async () => {
		sdk.listIntegrations.mockResolvedValue({
			data: [integration({ id: 'tavily-1', provider: 'tavily', is_default: true })]
		});
		sdk.createIntegration.mockResolvedValue({ data: null, error: null });

		const { container, getByText } = await mountPage();
		await fireEvent.change(select(container), { target: { value: 'searxng' } });

		// The assistant still searches with Tavily until the choice is saved.
		expect(getByText('serverAdmin.webSearchSwitchHint {"provider":"Tavily"}')).toBeTruthy();
		expect(container.querySelector('#searxng-url')).toBeTruthy();

		await fireEvent.input(container.querySelector('#searxng-url')!, {
			target: { value: ' http://searxng:8080 ' }
		});
		await fireEvent.click(saveButton(container));

		await waitFor(() => expect(sdk.createIntegration).toHaveBeenCalledOnce());
		expect(sdk.createIntegration.mock.calls[0][0]).toMatchObject({
			name: 'SearXNG',
			integration_type: 'web_search',
			provider: 'searxng',
			config: { base_url: 'http://searxng:8080', language: '' },
			enabled: true,
			is_default: true
		});
	});

	it('refuses to save a SearXNG provider without an instance', async () => {
		sdk.listIntegrations.mockResolvedValue({ data: [] });

		const { container } = await mountPage();
		await fireEvent.change(select(container), { target: { value: 'searxng' } });
		await fireEvent.click(saveButton(container));

		expect(sdk.toastError).toHaveBeenCalledWith('serverAdmin.searxngUrlRequired');
		expect(sdk.createIntegration).not.toHaveBeenCalled();
	});

	it('updates the stored integration when a provider is saved again', async () => {
		const searxng = integration({ id: 'searxng-1', provider: 'searxng', is_default: true });
		sdk.listIntegrations.mockResolvedValue({ data: [searxng] });
		sdk.updateIntegration.mockResolvedValue({ data: searxng, error: null });

		const { container } = await mountPage();
		expect((container.querySelector('#searxng-url') as HTMLInputElement).value).toBe('');
		await fireEvent.input(container.querySelector('#searxng-url')!, {
			target: { value: 'https://searx.example.com' }
		});
		await fireEvent.click(saveButton(container));

		await waitFor(() => expect(sdk.updateIntegration).toHaveBeenCalledOnce());
		expect(sdk.updateIntegration.mock.calls[0][0]).toBe('searxng-1');
		// Saving is also what makes the provider the active one.
		expect(sdk.updateIntegration.mock.calls[0][1]).toMatchObject({
			config: { base_url: 'https://searx.example.com', language: '' },
			enabled: true,
			is_default: true
		});
		expect(sdk.createIntegration).not.toHaveBeenCalled();
	});

	it('leaves web search to the environment when that is where it is configured', async () => {
		sdk.listIntegrations.mockResolvedValue({
			data: [
				integration({ id: 'FROM_CONFIG', provider: 'searxng', read_only: true, is_default: true }),
				integration({ id: 'tavily-1', provider: 'tavily' })
			]
		});

		const { container, getByText, queryByText } = await mountPage();

		expect(getByText('serverAdmin.webSearchEnvConfigured {"provider":"SearXNG"}')).toBeTruthy();
		expect(select(container)).toBeNull();
		expect(queryByText('serverAdmin.webSearchSwitchHint {"provider":"SearXNG"}')).toBeNull();
	});

	it('no longer asks for a response limit on the provider', async () => {
		sdk.listIntegrations.mockResolvedValue({ data: [] });

		const { container } = await mountPage();

		expect(container.querySelector('#providerMaxTokens')).toBeNull();
		expect(container.querySelector('#providerTemperature')).toBeTruthy();
	});
});

describe('server admin settings: usage limits', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		state.custom = {};
		sdk.listIntegrations.mockResolvedValue({ data: [] });
	});

	it('puts the assistant back on the limits the admin saved', async () => {
		// Limits were switched off, while the assistant record still enforces
		// the ones an older chatbot definition set.
		state.custom = { 'wayli.ai.daily_request_limit': 0, 'wayli.ai.daily_token_budget': 0 };
		sdk.listChatbots.mockResolvedValue({ data: assistant(200, 100000) });

		await mountPage();

		await waitFor(() => expect(sdk.updateChatbot).toHaveBeenCalledOnce());
		expect(sdk.updateChatbot.mock.calls[0][0]).toBe('chatbot-1');
		expect(sdk.updateChatbot.mock.calls[0][1]).toEqual({
			daily_request_limit: 0,
			daily_token_budget: 0
		});
	});

	it('leaves the assistant alone when it already enforces the saved limits', async () => {
		state.custom = { 'wayli.ai.daily_request_limit': 100, 'wayli.ai.daily_token_budget': 200000 };
		sdk.listChatbots.mockResolvedValue({ data: assistant(100, 200000) });

		await mountPage();

		expect(sdk.updateChatbot).not.toHaveBeenCalled();
	});

	it('a fresh install starts unlimited, the Wayli default', async () => {
		// Nothing was ever saved, and the synced assistant carries the Fluxbase
		// platform defaults.
		sdk.listChatbots.mockResolvedValue({ data: assistant(500, 100000) });

		await mountPage();

		await waitFor(() => expect(sdk.updateChatbot).toHaveBeenCalledOnce());
		expect(sdk.updateChatbot.mock.calls[0][1]).toEqual({
			daily_request_limit: 0,
			daily_token_budget: 0
		});
	});
});
