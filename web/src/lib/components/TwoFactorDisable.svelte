<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { ShieldOff, AlertCircle, X } from 'lucide-svelte';
	import { ServiceAdapter } from '$lib/services/api/service-adapter';
	import { sessionStore } from '$lib/stores/auth';
	import { translate } from '$lib/i18n';

	// Use the reactive translation function
	let t = $derived($translate);

	let { open = $bindable(false) } = $props();

	const dispatch = createEventDispatcher();

	let password = $state('');
	let isLoading = $state(false);
	let error = $state<string | null>(null);

	async function handleDisable() {
		if (!password) {
			error = 'Password is required';
			return;
		}

		isLoading = true;
		error = null;

		try {
			const session = $sessionStore;
			if (!session) {
				throw new Error('No session found');
			}

			const serviceAdapter = new ServiceAdapter({ session });
			await serviceAdapter.disable2FA(password);

			toast.success(t('auth.twoFactorDisabled'));
			dispatch('success');
			handleClose();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Failed to disable 2FA';
			toast.error(error);
		} finally {
			isLoading = false;
		}
	}

	function handleClose() {
		open = false;
		password = '';
		error = null;
	}
</script>

{#if open}
	<!-- Modal Overlay -->
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
		onclick={handleClose}
		onkeydown={(e) => {
			if (e.key === 'Escape') handleClose();
		}}
		role="button"
		tabindex="0"
		aria-label={t('common.ui.closeModal')}
	>
		<!-- Modal Box -->
		<div
			class="animate-fade-in bg-card border-border relative w-full max-w-md rounded-2xl border p-8 shadow-2xl"
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => e.stopPropagation()}
			role="dialog"
			aria-modal="true"
			tabindex="-1"
		>
			<!-- Close Button -->
			<button
				onclick={handleClose}
				class="text-muted-foreground hover:bg-muted hover:text-muted-foreground absolute top-4 right-4 rounded-full p-2"
				aria-label={t('common.actions.close')}
			>
				<X class="h-5 w-5" />
			</button>

			<!-- Header -->
			<div class="mb-6 flex items-center gap-3">
				<div
					class="flex h-12 w-12 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/30"
				>
					<ShieldOff class="h-6 w-6 text-red-600 dark:text-red-400" />
				</div>
				<div>
					<h2 class="text-foreground text-2xl font-bold">{t('accountSettings.disable2FATitle')}</h2>
					<p class="text-muted-foreground text-sm">{t('accountSettings.confirmPasswordTitle')}</p>
				</div>
			</div>

			<!-- Warning Message -->
			<div
				class="mb-6 flex items-start gap-2 rounded-lg border border-yellow-200 bg-yellow-50 p-3 dark:border-yellow-800 dark:bg-yellow-900/20"
			>
				<AlertCircle class="mt-0.5 h-4 w-4 flex-shrink-0 text-yellow-600 dark:text-yellow-400" />
				<div class="text-sm">
					<p class="font-semibold text-yellow-900 dark:text-yellow-100">
						{t('accountSettings.warning')}
					</p>
					<p class="mt-1 text-yellow-700 dark:text-yellow-300">
						{t('accountSettings.disable2FAConsequence')}
					</p>
				</div>
			</div>

			{#if error}
				<div
					class="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-800 dark:bg-red-900/20"
				>
					<AlertCircle class="mt-0.5 h-4 w-4 flex-shrink-0 text-red-600 dark:text-red-400" />
					<p class="text-sm text-red-700 dark:text-red-300">{error}</p>
				</div>
			{/if}

			<!-- Password Input -->
			<div class="mb-6">
				<label
					for="disable-2fa-password"
					class="text-muted-foreground mb-2 block text-sm font-medium"
				>
					{t('accountSettings.enterYourPassword')}
				</label>
				<input
					id="disable-2fa-password"
					type="password"
					bind:value={password}
					placeholder="••••••••"
					class="dark:border-border dark:bg-card dark:text-foreground w-full rounded-lg border border-gray-300 bg-gray-50 px-4 py-3 text-gray-900 transition focus:border-red-500 focus:ring-2 focus:ring-red-500 focus:outline-none"
					onkeydown={(e) => {
						if (e.key === 'Enter' && password) {
							handleDisable();
						}
					}}
				/>
			</div>

			<!-- Action Buttons -->
			<div class="flex gap-3">
				<button
					onclick={handleClose}
					class="dark:border-border dark:text-muted-foreground bg-card hover:bg-muted flex-1 rounded-lg border border-gray-300 px-6 py-3 font-semibold text-gray-700 shadow transition-all duration-200"
				>
					{t('common.actions.cancel')}
				</button>
				<button
					onclick={handleDisable}
					disabled={isLoading || !password}
					class="flex-1 rounded-lg bg-red-600 px-6 py-3 font-semibold text-white shadow transition-all duration-200 hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
				>
					{isLoading ? t('common.status.disabling') : t('accountSettings.disable2FA')}
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.animate-fade-in {
		animation: fadeIn 0.2s ease-in-out;
	}

	@keyframes fadeIn {
		from {
			opacity: 0;
			transform: scale(0.95);
		}
		to {
			opacity: 1;
			transform: scale(1);
		}
	}
</style>
