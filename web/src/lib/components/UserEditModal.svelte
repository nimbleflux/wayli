<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { User as UserIcon, Mail, X } from 'lucide-svelte';

	import RoleSelector from './RoleSelector.svelte';
	import UserAvatar from './ui/UserAvatar.svelte';

	import type { UserProfile } from '$lib/types/user.types';
	import { translate } from '$lib/i18n';

	let t = $derived($translate);

	let {
		isOpen = false,
		user = null,
		onClose,
		onSave
	} = $props<{
		isOpen: boolean;
		user: UserProfile | null;
		onClose?: () => void;
		onSave?: (user: UserProfile) => void;
	}>();

	let localUser = $state<UserProfile | null>(null);

	$effect(() => {
		if (user) {
			// Create a local copy to avoid modifying the original user object directly
			localUser = JSON.parse(JSON.stringify(user));
			// Ensure role is always set to a valid value
			if (!localUser!.role || (localUser!.role !== 'admin' && localUser!.role !== 'user')) {
				localUser!.role = 'user';
			}
		}
	});

	// Handle Escape key globally
	$effect(() => {
		if (isOpen) {
			const handleKeydown = (e: KeyboardEvent) => {
				if (e.key === 'Escape') {
					closeModal();
				}
			};

			window.addEventListener('keydown', handleKeydown);

			return () => {
				window.removeEventListener('keydown', handleKeydown);
			};
		}
	});

	function closeModal() {
		if (onClose) {
			onClose();
		}
	}

	function saveUser() {
		if (onSave && localUser) {
			onSave(localUser);
		}
	}
</script>

{#if isOpen && user}
	<div
		class="fixed inset-0 z-[100] flex items-center justify-center bg-black/60"
		onclick={closeModal}
		onkeydown={(e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				closeModal();
			}
		}}
		role="button"
		tabindex="0"
		aria-label={t('common.ui.closeModal')}
	>
		<div
			class="bg-card relative w-full max-w-lg rounded-xl p-8 shadow-2xl"
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => e.stopPropagation()}
			role="dialog"
			aria-modal="true"
			tabindex="-1"
		>
			<!-- Modal Header -->
			<div class="mb-6 flex items-start justify-between">
				<div>
					<h2 id="user-edit-modal-title" class="text-foreground text-2xl font-bold">
						{t('serverAdmin.editUserModal')}
					</h2>
					<p class="text-muted-foreground">{t('serverAdmin.updateUserDescription')}</p>
				</div>
				<button
					onclick={closeModal}
					class="text-muted-foreground hover:bg-muted dark:hover:bg-muted rounded-full p-1 transition-colors"
					aria-label={t('common.ui.closeModal')}
				>
					<X class="h-6 w-6" />
				</button>
			</div>

			<!-- User Info -->
			{#if localUser}
				<div class="mb-8 flex items-center gap-4">
					<UserAvatar user={localUser} />
					<div>
						<p class="text-foreground text-lg font-semibold">
							{localUser.full_name ||
								`${localUser.first_name || ''} ${localUser.last_name || ''}`.trim() ||
								'N/A'}
						</p>
						<p class="text-muted-foreground text-sm">{localUser.email}</p>
					</div>
				</div>
			{/if}

			<!-- Form Fields -->
			{#if localUser}
				<div class="space-y-6">
					<div class="grid grid-cols-2 gap-4">
						<div>
							<label for="firstName" class="text-muted-foreground mb-1 block text-sm font-medium"
								>{t('common.fields.firstName')}</label
							>
							<div class="relative">
								<UserIcon
									class="text-muted-foreground absolute top-1/2 left-3 h-5 w-5 -translate-y-1/2"
								/>
								<input
									type="text"
									id="firstName"
									bind:value={localUser.first_name}
									class="focus:border-primary focus:ring-primary dark:border-border dark:bg-muted dark:focus:border-primary dark:focus:ring-primary w-full rounded-lg border border-gray-300 bg-gray-50 py-3 pr-4 pl-10 text-gray-900 dark:text-white"
									placeholder={t('common.placeholders.firstNamePlaceholder')}
								/>
							</div>
						</div>

						<div>
							<label for="lastName" class="text-muted-foreground mb-1 block text-sm font-medium"
								>{t('common.fields.lastName')}</label
							>
							<div class="relative">
								<UserIcon
									class="text-muted-foreground absolute top-1/2 left-3 h-5 w-5 -translate-y-1/2"
								/>
								<input
									type="text"
									id="lastName"
									bind:value={localUser.last_name}
									class="focus:border-primary focus:ring-primary dark:border-border dark:bg-muted dark:focus:border-primary dark:focus:ring-primary w-full rounded-lg border border-gray-300 bg-gray-50 py-3 pr-4 pl-10 text-gray-900 dark:text-white"
									placeholder={t('common.placeholders.lastNamePlaceholder')}
								/>
							</div>
						</div>
					</div>

					<div>
						<label for="email" class="text-muted-foreground mb-1 block text-sm font-medium"
							>{t('common.fields.emailAddress')}</label
						>
						<div class="relative">
							<Mail
								class="text-muted-foreground absolute top-1/2 left-3 h-5 w-5 -translate-y-1/2"
							/>
							<input
								type="email"
								id="email"
								bind:value={localUser.email}
								class="focus:border-primary focus:ring-primary dark:border-border dark:bg-muted dark:focus:border-primary dark:focus:ring-primary w-full rounded-lg border border-gray-300 bg-gray-50 py-3 pr-4 pl-10 text-gray-900 dark:text-white"
								placeholder={t('common.placeholders.emailPlaceholder')}
							/>
						</div>
					</div>

					<div>
						<span class="text-muted-foreground mb-2 block text-sm font-medium"
							>{t('common.fields.role')}</span
						>
						<RoleSelector bind:role={localUser.role} />
					</div>
				</div>
			{/if}

			<!-- Modal Footer -->
			<div class="mt-8 flex justify-end gap-3">
				<button
					onclick={closeModal}
					class="dark:text-muted-foreground hover:bg-muted rounded-lg px-5 py-2.5 text-sm font-medium text-gray-700"
				>
					{t('common.actions.cancel')}
				</button>
				<button
					onclick={saveUser}
					class="bg-primary hover:bg-primary/90 rounded-lg px-5 py-2.5 text-sm font-medium text-white"
				>
					{t('common.actions.saveChanges')}
				</button>
			</div>
		</div>
	</div>
{/if}
