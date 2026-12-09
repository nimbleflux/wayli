<script lang="ts">
	import { createEventDispatcher, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { Shield, Copy, CheckCircle, AlertCircle, X } from 'lucide-svelte';
	import { ServiceAdapter } from '$lib/services/api/service-adapter';
	import { sessionStore } from '$lib/stores/auth';
	import { translate } from '$lib/i18n';
	import type { TwoFactorSetupResponse, TwoFactorEnableResponse } from '$lib/types/user.types';

	// Use the reactive translation function
	let t = $derived($translate);

	let { open = $bindable(false) } = $props();

	const dispatch = createEventDispatcher();

	// Steps: 'setup', 'verify', 'complete'
	let currentStep = $state<'setup' | 'verify' | 'complete'>('setup');
	let isLoading = $state(false);
	let error = $state<string | null>(null);

	// Setup data
	let setupData = $state<TwoFactorSetupResponse | null>(null);
	let qrCodeSrc = $state<string>('');
	let secret = $state<string>('');
	let manualEntryKey = $state<string>('');

	// Verification data
	let verificationCode = $state('');
	let backupCodes = $state<string[]>([]);

	// State for copied feedback
	let secretCopied = $state(false);
	let backupCodesCopied = $state(false);

	$effect(() => {
		if (open && currentStep === 'setup') {
			initializeSetup();
		}
	});

	async function initializeSetup() {
		isLoading = true;
		error = null;

		try {
			const session = $sessionStore;
			if (!session) {
				throw new Error('No session found');
			}

			const serviceAdapter = new ServiceAdapter({ session });
			const data = await serviceAdapter.setup2FA();

			setupData = data as TwoFactorSetupResponse;
			qrCodeSrc = data.qr_code;
			secret = data.secret;
			manualEntryKey = data.secret;
		} catch (err) {
			error = err instanceof Error ? err.message : 'Failed to initialize 2FA setup';
			toast.error(error);
		} finally {
			isLoading = false;
		}
	}

	async function handleVerifyCode() {
		if (!verificationCode || verificationCode.length !== 6) {
			error = '2FA code must be 6 digits';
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
			const result = (await serviceAdapter.enable2FA(verificationCode)) as TwoFactorEnableResponse;

			backupCodes = result.backup_codes || [];
			currentStep = 'complete';
			toast.success(t('auth.twoFactorEnabled'));
		} catch (err) {
			error = err instanceof Error ? err.message : 'Failed to verify code';
			toast.error(error);
		} finally {
			isLoading = false;
		}
	}

	function copyToClipboard(text: string, type: 'secret' | 'backupCodes') {
		navigator.clipboard.writeText(text).then(() => {
			if (type === 'secret') {
				secretCopied = true;
				setTimeout(() => (secretCopied = false), 2000);
				toast.success(t('auth.secretCopied'));
			} else {
				backupCodesCopied = true;
				setTimeout(() => (backupCodesCopied = false), 2000);
				toast.success(t('auth.backupCodesCopied'));
			}
		});
	}

	function handleClose() {
		if (currentStep === 'complete') {
			dispatch('success');
		}
		open = false;
		// Reset state
		currentStep = 'setup';
		setupData = null;
		qrCodeSrc = '';
		secret = '';
		verificationCode = '';
		backupCodes = [];
		error = null;
	}

	function handleBackupCodesDownload() {
		const content = backupCodes.join('\n');
		const blob = new Blob([content], { type: 'text/plain' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = 'wayli-2fa-backup-codes.txt';
		a.click();
		URL.revokeObjectURL(url);
		toast.success(t('auth.backupCodesDownloaded'));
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
			class="animate-fade-in bg-card border-border relative max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border p-8 shadow-2xl"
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
					class="bg-primary/10 dark:bg-primary/30 flex h-12 w-12 items-center justify-center rounded-full"
				>
					<Shield class="text-primary dark:text-muted-foreground h-6 w-6" />
				</div>
				<div>
					<h2 class="text-foreground text-2xl font-bold">
						{currentStep === 'setup'
							? t('accountSettings.setup2FA')
							: currentStep === 'verify'
								? t('accountSettings.verifyCode')
								: t('accountSettings.backupCodes')}
					</h2>
					<p class="text-muted-foreground text-sm">
						{currentStep === 'setup'
							? t('accountSettings.step1ScanQR')
							: currentStep === 'verify'
								? t('accountSettings.step2EnterCode')
								: t('accountSettings.step3BackupCodes')}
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

			<!-- Setup Step -->
			{#if currentStep === 'setup'}
				{#if isLoading}
					<div class="flex flex-col items-center justify-center py-12">
						<div
							class="border-primary h-12 w-12 animate-spin rounded-full border-4 border-t-transparent"
						></div>
						<p class="text-muted-foreground mt-4 text-sm">
							{t('accountSettings.generatingQRCode')}
						</p>
					</div>
				{:else if qrCodeSrc}
					<div class="space-y-6">
						<!-- QR Code -->
						<div class="flex justify-center">
							<div class="border-border rounded-lg border-4 bg-white p-4">
								<img src={qrCodeSrc} alt={t('common.ui.qrCodeAlt')} class="h-48 w-48" />
							</div>
						</div>

						<!-- Instructions -->
						<div class="text-muted-foreground space-y-2 text-sm">
							<p class="font-semibold">{t('accountSettings.scanQRHint')}</p>
							<ul class="text-muted-foreground list-inside list-disc space-y-1">
								<li>Google Authenticator</li>
								<li>Microsoft Authenticator</li>
								<li>Authy</li>
								<li>{t('accountSettings.orAnyTOTPCompatibleApp')}</li>
							</ul>
						</div>

						<!-- Manual Entry -->
						<div class="dark:bg-card border-border rounded-lg border bg-gray-50 p-4">
							<p class="text-muted-foreground mb-2 text-sm font-medium">
								{t('accountSettings.orEnterThisCodeManually')}
							</p>
							<div class="flex items-center gap-2">
								<code
									class="dark:text-foreground bg-card flex-1 rounded px-3 py-2 font-mono text-sm text-gray-900"
								>
									{manualEntryKey}
								</code>
								<button
									onclick={() => copyToClipboard(manualEntryKey, 'secret')}
									class="hover:bg-muted dark:text-muted-foreground dark:hover:bg-muted rounded-lg p-2 text-gray-600"
									aria-label={t('common.ui.copySecret')}
								>
									{#if secretCopied}
										<CheckCircle class="h-5 w-5 text-green-600" />
									{:else}
										<Copy class="h-5 w-5" />
									{/if}
								</button>
							</div>
						</div>

						<!-- Next Button -->
						<button
							onclick={() => (currentStep = 'verify')}
							class="bg-primary hover:bg-primary/90 w-full rounded-lg px-6 py-3 font-semibold text-white shadow transition-all duration-200"
						>
							{t('accountSettings.continueToVerification')}
						</button>
					</div>
				{/if}
			{/if}

			<!-- Verify Step -->
			{#if currentStep === 'verify'}
				<div class="space-y-6">
					<div>
						<p class="text-muted-foreground mb-4 text-sm">
							{t('accountSettings.enterCodeToFinishSetup')}
						</p>
						<input
							type="text"
							bind:value={verificationCode}
							placeholder="000000"
							maxlength="6"
							pattern="[0-9]*"
							inputmode="numeric"
							class="focus:border-primary focus:ring-primary dark:border-border dark:bg-card dark:text-foreground w-full rounded-lg border border-gray-300 bg-gray-50 px-4 py-3 text-center font-mono text-2xl tracking-widest text-gray-900 transition focus:ring-2 focus:outline-none"
							oninput={(e) => {
								const target = e.target as HTMLInputElement;
								target.value = target.value.replace(/[^0-9]/g, '');
								verificationCode = target.value;
							}}
						/>
					</div>

					<div class="flex gap-3">
						<button
							onclick={() => (currentStep = 'setup')}
							class="dark:border-border dark:text-muted-foreground bg-card hover:bg-muted flex-1 rounded-lg border border-gray-300 px-6 py-3 font-semibold text-gray-700 shadow transition-all duration-200"
						>
							{t('common.actions.back')}
						</button>
						<button
							onclick={handleVerifyCode}
							disabled={isLoading || verificationCode.length !== 6}
							class="bg-primary hover:bg-primary/90 flex-1 rounded-lg px-6 py-3 font-semibold text-white shadow transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-50"
						>
							{isLoading ? t('common.status.verifying') : t('accountSettings.verifyEnable')}
						</button>
					</div>
				</div>
			{/if}

			<!-- Complete Step -->
			{#if currentStep === 'complete'}
				<div class="space-y-6">
					<!-- Success Message -->
					<div
						class="flex items-start gap-3 rounded-lg border border-green-200 bg-green-50 p-4 dark:border-green-800 dark:bg-green-900/20"
					>
						<CheckCircle class="mt-0.5 h-5 w-5 flex-shrink-0 text-green-600 dark:text-green-400" />
						<div>
							<p class="font-semibold text-green-900 dark:text-green-100">
								{t('accountSettings.twoFactorEnabledSuccess')}
							</p>
							<p class="mt-1 text-sm text-green-700 dark:text-green-300">
								{t('accountSettings.accountSecured')}
							</p>
						</div>
					</div>

					<!-- Backup Codes -->
					<div>
						<p class="text-foreground mb-3 text-sm font-semibold">
							{t('accountSettings.saveYourBackupCodes')}
						</p>
						<div
							class="mb-3 rounded-lg border border-yellow-200 bg-yellow-50 p-3 dark:border-yellow-800 dark:bg-yellow-900/20"
						>
							<p class="text-xs text-yellow-800 dark:text-yellow-200">
								<strong>{t('accountSettings.important')}</strong>
								{t('accountSettings.backupCodesWarning')}
							</p>
						</div>
						<div class="dark:bg-card border-border rounded-lg border bg-gray-50 p-4">
							<div class="grid grid-cols-2 gap-2 font-mono text-sm">
								{#each backupCodes as code}
									<div
										class="dark:bg-muted dark:text-foreground rounded bg-white px-3 py-2 text-gray-900"
									>
										{code}
									</div>
								{/each}
							</div>
						</div>
					</div>

					<!-- Action Buttons -->
					<div class="flex gap-3">
						<button
							onclick={() => copyToClipboard(backupCodes.join('\n'), 'backupCodes')}
							class="dark:border-border dark:text-muted-foreground bg-card hover:bg-muted flex-1 rounded-lg border border-gray-300 px-4 py-3 font-semibold text-gray-700 shadow transition-all duration-200"
						>
							{backupCodesCopied
								? t('accountSettings.copied')
								: t('accountSettings.copyBackupCodes')}
						</button>
						<button
							onclick={handleBackupCodesDownload}
							class="dark:border-border dark:text-muted-foreground bg-card hover:bg-muted flex-1 rounded-lg border border-gray-300 px-4 py-3 font-semibold text-gray-700 shadow transition-all duration-200"
						>
							{t('common.actions.download')}
						</button>
					</div>

					<!-- Finish Button -->
					<button
						onclick={handleClose}
						class="bg-primary hover:bg-primary/90 w-full rounded-lg px-6 py-3 font-semibold text-white shadow transition-all duration-200"
					>
						{t('accountSettings.done')}
					</button>
				</div>
			{/if}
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
