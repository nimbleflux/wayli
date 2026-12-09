<script lang="ts">
	import { X } from 'lucide-svelte';
	import { fade, fly } from 'svelte/transition';
	import { t } from '$lib/i18n';

	export let open = false;
	export let title = '';
	export let size: 'sm' | 'md' | 'lg' | 'xl' = 'md';
	export let showCloseButton = true;
	export let closeOnBackdropClick = true;
	export let closeOnEscape = true;
	export let onClose: (() => void) | undefined = undefined;

	const sizeClasses = {
		sm: 'max-w-sm',
		md: 'max-w-md',
		lg: 'max-w-lg',
		xl: 'max-w-4xl'
	};

	function handleBackdropClick() {
		if (closeOnBackdropClick) {
			closeModal();
		}
	}

	function handleEscapeKey(event: KeyboardEvent) {
		if (closeOnEscape && event.key === 'Escape') {
			closeModal();
		}
	}

	function closeModal() {
		if (onClose) {
			onClose();
		}
	}
</script>

<svelte:window onkeydown={handleEscapeKey} />

{#if open}
	<div
		transition:fade={{ duration: 150 }}
		class="fixed inset-0 z-50 flex cursor-pointer items-start justify-center bg-black/40 p-4 backdrop-blur-sm transition-all"
		style="height: 100vh; width: 100vw; top: 0; left: 0; right: 0; bottom: 0; position: fixed; min-height: 100vh; max-height: none; overflow: hidden;"
		role="dialog"
		aria-modal="true"
		aria-labelledby="modal-title"
		tabindex="0"
		onclick={handleBackdropClick}
		onkeydown={(e) => {
			if (e.key === 'Escape') handleBackdropClick();
		}}
	>
		<div
			transition:fly={{ y: 8, duration: 200 }}
			class="relative w-full cursor-default rounded-2xl p-8 shadow-2xl {sizeClasses[
				size
			]} bg-card my-4 max-h-[calc(100vh-2rem)] overflow-y-auto"
			role="dialog"
			aria-modal="true"
			tabindex="-1"
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => {
				if (e.key === 'Escape') handleBackdropClick();
			}}
		>
			<!-- Header -->
			{#if title || showCloseButton}
				<div class="mb-6 flex items-start justify-between">
					{#if title}
						<h2 id="modal-title" class="text-foreground text-2xl font-bold">
							{title}
						</h2>
					{/if}
					{#if showCloseButton}
						<button
							type="button"
							class="text-muted-foreground absolute top-4 right-4 cursor-pointer p-1 transition-colors hover:text-red-500"
							onclick={closeModal}
							onkeydown={(e) => {
								if (e.key === 'Enter') closeModal();
							}}
							aria-label={t('common.ui.closeModal')}
						>
							<X class="h-5 w-5" />
						</button>
					{/if}
				</div>
			{/if}

			<!-- Content -->
			<div class="space-y-6">
				<slot />
			</div>
		</div>
	</div>
{/if}
