<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { Alert } from '$lib/components/ui';
	import { translate } from '$lib/i18n';

	let t = $derived($translate);
</script>

<div class="flex min-h-[60vh] items-center justify-center p-6">
	<div class="w-full max-w-md space-y-4">
		<Alert variant="error" title={page.status ? `Error ${page.status}` : 'Something went wrong'}>
			<p>{page.error?.message ?? t('common.unexpectedError')}</p>
		</Alert>
		<div class="flex justify-center">
			<button
				type="button"
				onclick={() => goto('/dashboard')}
				class="bg-primary hover:bg-primary/90 text-primary-foreground rounded-lg px-4 py-2 text-sm font-medium transition-colors"
			>
				{t('common.backToDashboard')}
			</button>
		</div>
	</div>
</div>
