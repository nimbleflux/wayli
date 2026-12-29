<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import {
		Send,
		Loader2,
		Plus,
		Copy,
		Check,
		X,
		MessageSquare,
		Trash2,
		Sparkles,
		ChevronRight,
		Brain,
		Wrench,
		Pencil,
		Share2,
		Square,
		Map,
		ListChecks
	} from 'lucide-svelte';
	import {
		ChatService,
		type ChatMessage,
		type AgentThought,
		type UsageStats,
		type DailyQuotaSnapshot,
		type QueryResultData,
		type TurnVerify,
		type ConfirmationRequest
	} from '$lib/services/chat.service';
	import {
		confirmationItemLine,
		summarizeConfirmation
	} from '$lib/services/assistant-confirmation';
	import {
		createTripFromSuggestion,
		createdTripOutcome,
		isTripCreateSuggestion
	} from '$lib/services/trip-suggestion.service';
	import { renderMarkdown } from '$lib/utils/markdown';
	import { linkedSites } from '$lib/utils/sources';
	import {
		extractSuggestions as aiExtractSuggestions,
		extractTurnSuggestions as aiExtractTurnSuggestions,
		looksLikeUnparsedProposal as aiLooksLikeUnparsedProposal,
		serializeCurrentPlan as aiSerializeCurrentPlan,
		isSuggestionAlreadyInPlan as aiIsSuggestionAlreadyInPlan,
		stripProposalBlocks as aiStripProposalBlocks
	} from '$lib/utils/ai-suggestions';
	import { translate, currentLocale } from '$lib/i18n';
	import { get } from 'svelte/store';
	import { aiDrawer, type AiPageContext, type PlanSuggestion } from '$lib/stores/ai-drawer';
	import { fade, fly, slide } from 'svelte/transition';
	import { focusTrap } from '$lib/utils/focus-trap';
	import { describeChatError, type ChatErrorKind } from '$lib/utils/chat-error';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';

	let t = $derived($translate);

	const CHATBOT = 'wayli-assistant';
	const NAMESPACE = 'wayli';

	type Conversation = { id: string; title?: string | null; updated_at?: string };

	type ChatTurn = {
		role: 'user' | 'assistant';
		content: string;
		// Agent reasoning events received while this assistant turn was streaming.
		// Populated only for assistant turns; empty for user turns.
		thoughts?: AgentThought[];
		// Token usage for this turn (populated on onDone). Not restored on reload
		// unless the server returns it in the persisted message.
		usage?: UsageStats;
		// Friendly progress step shown while streaming (from onProgress). Cleared on done.
		streamingStep?: string;
		// Query results returned by tools during this turn (from onQueryResult).
		queryResults?: QueryResultData[];
		// Each specialist's own answer when the turn ran more than one (the
		// final message is then a rewrite of theirs). Populated after the turn
		// and on reload, assistant turns only.
		agentOutputs?: Record<string, string>;
		// 2026.12.4 verdicts: the answer hit the model's token limit, and the
		// verifier's language/grounding result (a repaired answer says so).
		truncated?: boolean;
		verify?: TurnVerify;
	};

	let messages = $state<ChatTurn[]>([]);
	let input = $state('');
	let isSending = $state(false);
	// A proposed write awaiting the user's answer (2026.12.4+). Cleared on
	// done/error/cancel so a stale question can never be answered late.
	let pendingConfirmation = $state<ConfirmationRequest | null>(null);
	// What the pending call will concretely do — for a plan proposal, the
	// items about to be saved — read from the arguments the model wrote.
	let confirmationSummary = $derived(
		summarizeConfirmation(pendingConfirmation?.tool_name, pendingConfirmation?.tool_args)
	);
	let isConnecting = $state(false);
	let connectionError = $state<string | null>(null);
	// Phase 3: live per-user daily quota (seeded on connect, refreshed onDone).
	let dailyQuota = $state<DailyQuotaSnapshot | null>(null);
	// The last user message text, so Retry can resend it after an error.
	let lastUserMsg = $state('');
	// Structured error kind for branching the UI (rate-limited / quota /
	// config / generation / network), the cause in the provider's words when the
	// server attached one, and whether sending again can help. Reset on a
	// successful send.
	let errorKind = $state<ChatErrorKind | null>(null);
	let errorReason = $state<string | null>(null);
	let errorCanRetry = $state(true);
	let inputEl: HTMLTextAreaElement | null = $state(null);
	let scrollContainer: HTMLElement | null = $state(null);
	// Track which messages have their reasoning panel expanded (keyed by message index).
	// ponytail: Svelte's scoped CSS doesn't see classes inside {#each} loops across
	// <details>, so we toggle a single chevron via state instead of CSS pseudo-selectors.
	let openThoughts = $state<Record<number, boolean>>({});

	// Track which messages have their query-results detail expanded (keyed by
	// message index), the same pattern as openThoughts.
	let openQueries = $state<Record<number, boolean>>({});
	let copiedIdx = $state<number | null>(null);

	// Expandable suggestion chips: track which chips are expanded and their edited values
	type SuggestionEdit = {
		day: number;
		time: string | null;
		noTime: boolean;
		cost: number | null;
		currency: string | null;
		type: string;
		address: string | null;
	};
	let expandedChips = $state<Set<string>>(new Set());
	let chipEdits = $state<Record<string, SuggestionEdit>>({});
	let chipAdded = $state<Set<string>>(new Set());
	let chipGeocoding = $state<Set<string>>(new Set());

	let conversations = $state<Conversation[]>([]);
	let showConversationList = $state(false);
	let activeConversationId = $state<string | null>(null);

	// Signature of the last plan context we sent to the model, used to detect
	// when the trip/plan changed mid-conversation so we can re-inject context.
	let lastSentPlanSig = '';

	// Mobile bottom-sheet drag state. The sheet starts expanded; dragging the
	// grabber handle down translates the panel, and releasing past a threshold
	// dismisses it. Desktop ignores these (the sheet is md:hidden-corrected).
	let sheetDragY = $state(0); // current vertical translate during a drag (px)
	let isDraggingSheet = $state(false);
	let dragStartY = 0;
	const SHEET_DISMISS_THRESHOLD = 120; // px dragged down to close

	function onSheetPointerDown(e: PointerEvent) {
		// Only the grabber handle initiates a drag (it has data-grabber).
		if (!(e.target as HTMLElement)?.closest('[data-grabber]')) return;
		isDraggingSheet = true;
		dragStartY = e.clientY;
		(e.target as Element).setPointerCapture?.(e.pointerId);
	}

	function onSheetPointerMove(e: PointerEvent) {
		if (!isDraggingSheet) return;
		// Only allow dragging downward (negative would pull the sheet up off-screen).
		sheetDragY = Math.max(0, e.clientY - dragStartY);
	}

	function onSheetPointerUp() {
		if (!isDraggingSheet) return;
		isDraggingSheet = false;
		if (sheetDragY > SHEET_DISMISS_THRESHOLD) {
			aiDrawer.close();
		}
		sheetDragY = 0;
	}

	let chatService: ChatService | null = null;
	// ponytail: pageContext is already reactive ($derived from $aiDrawer).
	// No need for a separate currentCtx snapshot — use pageContext directly in
	// reactive UI ($derived, templates) and read its current value in async
	// callbacks (send, showGreeting) via the closure variable.

	// Reactive: subscribe to drawer store
	let drawerState = $derived($aiDrawer);
	let isOpen = $derived(drawerState.open);
	let pageContext = $derived(drawerState.pageContext);

	// Context badge for the footer
	let contextLabel = $derived(
		pageContext.page === 'plan'
			? `${t('ai.planning')}: ${pageContext.trip_title ?? ''}`
			: pageContext.page === 'statistics'
				? t('ai.context.statistics')
				: pageContext.page === 'trips'
					? t('ai.context.trips')
					: pageContext.page === 'journal'
						? t('ai.context.journal')
						: pageContext.page === 'want-to-visit'
							? t('ai.context.wantToVisit')
							: t('ai.dataAnalysis')
	);

	// Suggestion chips render when there's something to act on: either a
	// registered write handler (plan items, wishlist, …) or a navigate chip
	// (which acts via goto() and needs no handler).
	let canAcceptSuggestions = $derived(
		(pageContext.page === 'plan' && aiDrawer.getAcceptSuggestionHandler() !== null) ||
			aiDrawer.getAcceptHandler('want_to_visit') !== undefined ||
			aiDrawer.getAcceptHandler('journal_draft') !== undefined ||
			aiDrawer.getAcceptHandler('trip') !== undefined
	);

	$effect(() => {
		// ponytail: touch pageContext so this $effect tracks it for any future
		// side effects (logging, analytics). Currently a no-op but keeps the
		// dependency graph explicit.
		void pageContext;
	});

	onMount(async () => {
		chatService = new ChatService();
		await loadConversations();
	});

	// Focus the input when the drawer opens, and refocus after each send
	$effect(() => {
		if (isOpen) {
			// small delay so the transition can mount the input first
			setTimeout(() => inputEl?.focus(), 50);
		}
	});

	$effect(() => {
		// ponytail: touch messages.length so this re-runs after every send;
		// refocus the input once the assistant reply starts streaming.
		void messages.length;
		if (isOpen && !isConnecting) {
			requestAnimationFrame(() => inputEl?.focus());
		}
	});

	onDestroy(() => {
		chatService?.disconnect();
	});

	async function loadConversations() {
		if (!chatService) return;
		try {
			const result = await chatService.listConversations({
				chatbot: CHATBOT,
				namespace: NAMESPACE
			});
			conversations = result.conversations ?? [];
		} catch (err) {
			console.warn('Failed to load conversations:', err);
		}
	}

	async function ensureConnected() {
		if (!chatService) return false;
		if (chatService.isConnected()) return true;
		isConnecting = true;
		connectionError = null;
		try {
			await chatService.connect({
				onContent: (_delta, full) => {
					const lastIdx = messages.length - 1;
					if (messages[lastIdx]?.role === 'assistant') {
						messages[lastIdx].content = full;
						messages = [...messages];
						scrollToBottom();
					}
				},
				onContentReset: () => {
					// The server withdrew the streamed answer (supervisor fallback
					// or a failed-verification repair, Fluxbase 2026.12.4+). The
					// service cleared its accumulator; clear the bubble so the
					// replacement streams into an empty one instead of mixing.
					const lastIdx = messages.length - 1;
					if (messages[lastIdx]?.role === 'assistant' && !isSending) return;
					if (messages[lastIdx]?.role === 'assistant') {
						messages[lastIdx].content = '';
						messages = [...messages];
					}
				},
				onAgentThought: (thought) => {
					// ponytail: append directly to the in-flight assistant message so
					// the reasoning panel updates live (collapsed by default — user
					// expands to watch the thought process as it streams in).
					const lastIdx = messages.length - 1;
					if (messages[lastIdx]?.role === 'assistant') {
						messages[lastIdx].thoughts = [...(messages[lastIdx].thoughts ?? []), thought];
						messages = [...messages];
						// Auto-scroll only if the user has expanded the panel for this
						// message; otherwise let it accumulate silently.
						if (openThoughts[lastIdx]) scrollToBottom();
					}
				},
				onProgress: (step, _message) => {
					// Surface a friendly progress step on the in-flight bubble so the
					// user sees "Searching your trips…" instead of a bare spinner.
					const lastIdx = messages.length - 1;
					if (messages[lastIdx]?.role === 'assistant') {
						messages[lastIdx].streamingStep = step;
						messages = [...messages];
						scrollToBottom();
					}
				},
				onQueryResult: (result) => {
					// Collect tool query results on the turn so we can surface a
					// "N rows found" summary under the message.
					const lastIdx = messages.length - 1;
					if (messages[lastIdx]?.role === 'assistant') {
						messages[lastIdx].queryResults = [...(messages[lastIdx].queryResults ?? []), result];
						messages = [...messages];
					}
				},
				onConfirmationRequired: (request) => {
					pendingConfirmation = request;
					scrollToBottom();
				},
				onDone: (usage, extras) => {
					isSending = false;
					pendingConfirmation = null;
					errorKind = null;
					errorReason = null;
					// Clear the streaming step indicator and capture per-turn usage +
					// live quota. The service already maps these from snake_case.
					const lastIdx = messages.length - 1;
					if (messages[lastIdx]?.role === 'assistant') {
						messages[lastIdx].streamingStep = undefined;
						if (usage) messages[lastIdx].usage = usage;
						messages = [...messages];
					}
					if (extras?.dailyQuota) {
						dailyQuota = extras.dailyQuota;
					}
					// Surface the 2026.12.4 turn verdicts on the bubble: a
					// token-truncated answer (plan blocks cut mid-item) and the
					// verifier's grounding result — a repaired answer says so
					// instead of silently rewriting itself.
					if (messages[lastIdx]?.role === 'assistant') {
						messages[lastIdx].truncated = extras?.truncated === true;
						messages[lastIdx].verify = extras?.verify;
					}
					// The stored turn may hold proposals the final message lacks.
					if (lastIdx >= 0 && messages[lastIdx]?.role === 'assistant') {
						void loadAgentOutputs(lastIdx);
					}
				},
				onError: (error: any, code?: string, detail?: string) => {
					console.error('Chat error:', error, code, detail);
					// Branch by code so the user gets an actionable banner instead
					// of a generic bubble. errorKind drives the styled banner below;
					// we drop the trailing '...' placeholder so the error doesn't
					// read as a normal assistant reply. The server attaches the
					// cause (detail) for instance admins only.
					const view = describeChatError(code, detail);
					errorKind = view.kind;
					errorReason = view.reason;
					errorCanRetry = view.canRetry;
					messages = messages.filter(
						(m, idx) => !(idx === messages.length - 1 && m.content === '...')
					);
					isSending = false;
				}
			});
			// Seed quota for the first turn (live updates arrive via onDone).
			chatService
				.getDailyUsageForName(CHATBOT)
				.then((q) => {
					dailyQuota = q;
				})
				.catch(() => {});
			isConnecting = false;
			return true;
		} catch (err: any) {
			connectionError = err?.message ?? String(err);
			isConnecting = false;
			return false;
		}
	}

	// Human-friendly "in 3 hours" style for the quota reset timestamp.
	function formatResetsAt(): string {
		const ts = dailyQuota?.resetsAt;
		if (!ts) return '';
		try {
			const d = new Date(ts);
			// If the reset is in the past or unparseable, fall back to a literal
			// time so we never render an empty "It resets ." clause.
			if (isNaN(d.getTime())) return '';
			const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
			const diffMs = d.getTime() - Date.now();
			const diffH = Math.round(diffMs / 3_600_000);
			if (Math.abs(diffH) >= 1) return rtf.format(diffH, 'hour');
			const diffM = Math.round(diffMs / 60_000);
			return rtf.format(diffM, 'minute');
		} catch {
			return '';
		}
	}

	// Map an opaque backend progress step to a friendly, localized verb shown
	// while the assistant works. The supervisor emits free-form step strings,
	// so unknown values fall back to a generic "Working…".
	function friendlyStep(step: string | undefined): string {
		if (!step) return t('ai.steps.working');
		const s = step.toLowerCase();
		if (s.includes('search') || s.includes('query') || s.includes('sql'))
			return t('ai.steps.searching');
		if (s.includes('read') || s.includes('journal') || s.includes('entry'))
			return t('ai.steps.reading');
		if (s.includes('plan') || s.includes('route')) return t('ai.steps.planning');
		if (s.includes('think') || s.includes('reason') || s.includes('synthes'))
			return t('ai.steps.thinking');
		if (s.includes('web') || s.includes('search the web')) return t('ai.steps.web');
		return t('ai.steps.working');
	}

	// Translate an internal agent codename (supervisor/sql/synthesizer/…) to a
	// friendly, localized label for the reasoning panel. Unknown agents fall
	// back to the raw name (still useful in the share/debug transcript).
	function friendlyAgent(name: string | undefined): string {
		if (!name) return '';
		const key = `ai.agents.${name}`;
		const label = t(key);
		// t() falls back to the key string when missing — detect that.
		return label === key ? name : label;
	}

	// Stop the in-flight generation. The service cancels the supervisor turn;
	// we clear the trailing placeholder + step indicator so the UI settles.
	function stopGeneration() {
		if (!chatService) return;
		try {
			chatService.cancel();
		} catch (err) {
			console.error('Stop failed:', err);
		}
		isSending = false;
		pendingConfirmation = null;
		// Remove the trailing '...' placeholder if it's still there, and clear
		// any lingering step indicator on the last assistant turn.
		messages = messages.filter((m, idx) => !(idx === messages.length - 1 && m.content === '...'));
		const lastIdx = messages.length - 1;
		if (messages[lastIdx]?.role === 'assistant') {
			messages[lastIdx].streamingStep = undefined;
			messages = [...messages];
		}
	}

	async function startNewConversation() {
		if (!chatService) return;
		const ok = await ensureConnected();
		if (!ok) return;
		try {
			const newId = await chatService.startChat(CHATBOT, NAMESPACE);
			activeConversationId = newId;
			messages = [];
		} catch (err: any) {
			connectionError = err?.message ?? String(err);
		}
	}

	async function loadConversation(convoId: string) {
		if (!chatService) return;
		const ok = await ensureConnected();
		if (!ok) return;
		try {
			await chatService.startChat(CHATBOT, NAMESPACE, convoId);
			const convo = await chatService.getConversation(convoId);
			activeConversationId = convoId;
			if (convo?.messages && Array.isArray(convo.messages)) {
				messages = convo.messages
					.map((m: any) => {
						const turn: ChatTurn = {
							role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
							content: String(m.content ?? m.text ?? '')
						};
						// Phase 3.3: restore per-turn usage if the server persisted it.
						if (m.usage && (m.usage.prompt_tokens || m.usage.completion_tokens)) {
							turn.usage = {
								promptTokens: m.usage.prompt_tokens ?? 0,
								completionTokens: m.usage.completion_tokens ?? 0,
								totalTokens: m.usage.total_tokens
							};
						}
						// The specialists' own answers travel with the stored turn.
						if (m.metadata?.agent_outputs) turn.agentOutputs = m.metadata.agent_outputs;
						return turn;
					})
					.filter((m) => m.content);
				scrollToBottom();
			}
			showConversationList = false;
		} catch (err: any) {
			console.error('Failed to load conversation:', err);
		}
	}

	async function deleteConversation(convoId: string) {
		if (!chatService) return;
		try {
			await chatService.deleteConversation(convoId);
			conversations = conversations.filter((c) => c.id !== convoId);
			if (activeConversationId === convoId) {
				activeConversationId = null;
				messages = [];
			}
		} catch (err) {
			console.error('Failed to delete conversation:', err);
		}
	}

	// The empty-state greeting, computed reactively from the current page
	// context (and re-rendered on locale change). Previously this was an
	// imperative showGreeting() that mutated messages and only ran on
	// conversation actions — so first-time users saw a bare empty-state string.
	// Now the empty state always shows the warm greeting.
	let greetingText = $derived.by(() => {
		const inPlanMode = pageContext.page === 'plan';
		const destination = pageContext.primary_city || pageContext.trip_title;
		if (inPlanMode && destination) {
			return pageContext.num_days != null
				? t('ai.planGreetingDays', { destination, days: pageContext.num_days })
				: t('ai.planGreeting', { destination });
		}
		return t('ai.greeting');
	});

	function scrollToBottom() {
		requestAnimationFrame(() => {
			if (scrollContainer) scrollContainer.scrollTop = scrollContainer.scrollHeight;
		});
	}

	/** Answer the pending confirmation_required event (approve or decline). */
	function answerConfirmation(approved: boolean) {
		const request = pendingConfirmation;
		if (!request || !chatService) return;
		try {
			chatService.confirm(request.confirmation_id, approved);
		} catch (err) {
			console.error('Confirmation failed:', err);
		}
		pendingConfirmation = null;
	}

	function copyMessage(idx: number) {
		const msg = messages[idx];
		if (!msg) return;
		navigator.clipboard.writeText(msg.content);
		copiedIdx = idx;
		setTimeout(() => (copiedIdx = null), 2000);
	}

	let shareOpen = $state(false);
	let shareText = $state('');
	let shareCopied = $state(false);

	function buildShareTranscript(): string {
		const lines: string[] = [
			'# AI Assistant conversation transcript',
			``,
			`- Chatbot: ${CHATBOT}`,
			`- Namespace: ${NAMESPACE}`,
			`- Page context: ${JSON.stringify(pageContext, null, 2)}`,
			`- Generated: ${new Date().toISOString()}`,
			``,
			`---`,
			``
		];
		for (let i = 0; i < messages.length; i++) {
			const m = messages[i];
			lines.push(`## ${m.role === 'user' ? 'User' : 'Assistant'} (${i})`);
			lines.push(``);
			lines.push(m.content);
			lines.push(``);
			// Phase 3.4: include per-turn token usage when available — invaluable
			// for debugging cost/quota issues from a shared transcript.
			if (m.usage) {
				lines.push(
					`> usage: prompt=${m.usage.promptTokens} completion=${m.usage.completionTokens}` +
						(m.usage.totalTokens != null ? ` total=${m.usage.totalTokens}` : '') +
						(m.usage.cachedTokens ? ` cached=${m.usage.cachedTokens}` : '')
				);
				lines.push(``);
			}
			if (m.thoughts && m.thoughts.length > 0) {
				lines.push(`<details><summary>Reasoning events (${m.thoughts.length})</summary>`);
				lines.push(``);
				for (const th of m.thoughts) {
					lines.push(`- **agent=${th.agent} kind=${th.kind}**`);
					if (th.tool_name) lines.push(`  - tool: ${th.tool_name}`);
					if (th.tool_args != null) lines.push(`  - args: ${JSON.stringify(th.tool_args)}`);
					if (th.delta) lines.push(`  - delta: ${th.delta}`);
					if (th.plan) {
						lines.push(`  - plan:`);
						lines.push(`    - route: ${th.plan.route?.join(' → ') ?? '-'}`);
						if (th.plan.sub_questions?.length) {
							lines.push(`    - sub_questions:`);
							for (const q of th.plan.sub_questions) lines.push(`      - ${q}`);
						}
						lines.push(
							`    - requires_synthesis=${th.plan.requires_synthesis} is_investigative=${th.plan.is_investigative} min_tool_calls=${th.plan.min_tool_calls}`
						);
					}
				}
				lines.push(``);
				lines.push(`</details>`);
				lines.push(``);
			}
		}
		if (connectionError) {
			lines.push(`## Connection error`);
			lines.push(``);
			lines.push('```');
			lines.push(connectionError);
			lines.push('```');
		}
		if (errorKind) {
			lines.push(`## Error kind: ${errorKind}`);
			if (errorReason) {
				lines.push(``);
				lines.push('```');
				lines.push(errorReason);
				lines.push('```');
			}
			lines.push(``);
		}
		// Same rule as the drawer's quota row: shown only when something is
		// actually limited (0 = unlimited).
		if (dailyQuota && (dailyQuota.requests.limit > 0 || dailyQuota.tokens.limit > 0)) {
			lines.push(`## Daily quota snapshot`);
			lines.push(``);
			lines.push('```json');
			lines.push(JSON.stringify(dailyQuota, null, 2));
			lines.push('```');
		}
		return lines.join('\n');
	}

	function openSharePanel() {
		shareText = buildShareTranscript();
		shareOpen = true;
	}

	function copyShareText() {
		navigator.clipboard.writeText(shareText);
		shareCopied = true;
		setTimeout(() => (shareCopied = false), 2000);
	}

	function downloadShareText() {
		const blob = new Blob([shareText], { type: 'text/markdown' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `ai-conversation-${new Date().toISOString().split('T')[0]}.md`;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		URL.revokeObjectURL(url);
	}

	// Suggestion parsing for plan mode (ported from TripPlannerChat). The pure
	// helpers live in $lib/utils/ai-suggestions.ts (unit-tested there); this
	// component keeps only the markdown bullet parser, which needs page context.
	type ParsedSuggestion = PlanSuggestion;

	function extractSuggestions(content: string): ParsedSuggestion[] {
		return aiExtractSuggestions(content, extractFromBullets);
	}

	// Suggestions for one turn: the final message, or when it carries none, the
	// specialists' own answers stored with it (see extractTurnSuggestions).
	function turnSuggestions(msg: ChatTurn): ParsedSuggestion[] {
		return aiExtractTurnSuggestions(msg.content, msg.agentOutputs, extractFromBullets);
	}

	// When two or more specialists answered, the final message is a rewrite of
	// theirs and the JSON block may be gone from it. Their answers are stored
	// with the turn, so fetch them for a turn whose final message has no
	// proposal. Skipped when no page can accept a proposal anyway.
	async function loadAgentOutputs(turnIdx: number) {
		if (!chatService || !canAcceptSuggestions) return;
		const own = aiExtractSuggestions(messages[turnIdx]?.content ?? '');
		if (own.some((s) => s.target !== 'navigate')) return;
		const conversationId = chatService.getConversationId();
		if (!conversationId) return;
		try {
			const convo = await chatService.getConversation(conversationId);
			// The assistant message of the turn that just finished is the last one.
			const list = convo?.messages ?? [];
			let outputs: Record<string, string> | undefined;
			for (let i = list.length - 1; i >= 0 && !outputs; i--) {
				outputs = list[i].role === 'assistant' ? list[i].metadata?.agent_outputs : undefined;
			}
			if (!outputs) return;
			messages = messages.map((m, idx) => (idx === turnIdx ? { ...m, agentOutputs: outputs } : m));
		} catch (err) {
			console.warn("Failed to load the specialists' answers for this turn:", err);
		}
	}

	// Whether a turn *looks* like it proposed plan items but failed to parse
	// (a fence present, or bolded bullets) — used to show a visible error.
	function looksLikeUnparsedProposal(content: string, parsed: ParsedSuggestion[]): boolean {
		return aiLooksLikeUnparsedProposal(content, parsed, canAcceptSuggestions);
	}

	// ponytail: bullet-point parser — extracts suggestions from the markdown
	// the model naturally produces even when it ignores JSON formatting rules.
	// Handles: ### Day N headings, - **Title** — desc, - Title: desc, N. **Title**
	function extractFromBullets(content: string): ParsedSuggestion[] {
		// Only parse in plan mode — don't produce chips for data-analysis responses
		if (pageContext.page !== 'plan') return [];

		const suggestions: ParsedSuggestion[] = [];
		let currentDay = 1;
		const seen = new Set<string>();

		for (const line of content.split('\n')) {
			// Track day from ### Day N: headings OR **Day N:** bold headers
			const dayMatch = line.match(/^(?:#{1,4}\s+|\*\*)\s*.*?\bDay\s+(\d+)\b/i);
			if (dayMatch) {
				currentDay = parseInt(dayMatch[1], 10);
				continue;
			}

			// Match bullet points: - text, * text, or N. text
			const bullet = line.match(/^\s*[-*]\s+(.+)|^\s*\d+\.\s+(.+)/);
			if (!bullet) continue;

			const rawText = (bullet[1] || bullet[2] || '').trim();
			if (!rawText || rawText.length < 4) continue;

			// Skip obvious non-activity lines
			if (/^(quick question|if you|do you|what's|what is|tell me|note:|tip:)/i.test(rawText))
				continue;

			// Extract title from **bold** or before separator
			let title = '';
			let desc = '';
			let timeHint = '';

			// Pattern: **Title** — description  OR  **Title** - description
			const boldMatch = rawText.match(/^\*\*(.+?)\*\*\s*[—–-]?\s*(.*)/);
			if (boldMatch) {
				title = boldMatch[1].trim();
				desc = boldMatch[2] || '';
			} else {
				// Pattern: TimeWord: Activity  (e.g., "Morning: Brandenburg Gate")
				const timePrefix = rawText.match(
					/^(morning|afternoon|evening|lunch|dinner|midday|noon|early|late|night|sunrise|sunset)\s*[:—–-]\s*(.+)/i
				);
				if (timePrefix) {
					timeHint = timePrefix[1].toLowerCase();
					// The activity after the colon — take first item if comma-separated
					const activities = timePrefix[2].split(/[,;]/)[0].trim();
					// Check if the activity itself is bold
					const innerBold = activities.match(/^\*\*(.+?)\*\*/);
					title = innerBold ? innerBold[1].trim() : activities;
					desc = timePrefix[2];
				} else {
					// Pattern: Title — description  OR  Title: description
					const sep = rawText.match(/^(.+?)\s*[—–-]\s+(.+)/);
					if (sep) {
						title = sep[1].replace(/\*\*/g, '').trim();
						desc = sep[2];
					} else {
						title = rawText.replace(/\*\*/g, '').trim();
					}
				}
			}

			// Clean up title: strip bold markers, trailing colons/semicolons, whitespace
			title = title
				.replace(/^\*\*/, '')
				.replace(/\*\*$/, '')
				.replace(/[:：]\s*$/, '')
				.trim();
			if (!title || title.length < 3) continue;

			// Dedupe by title (case-insensitive)
			const titleKey = title.toLowerCase().slice(0, 40);
			if (seen.has(titleKey)) continue;
			seen.add(titleKey);

			suggestions.push({
				day: currentDay,
				title,
				type: inferType(title, desc),
				time: timeHint ? inferTime(timeHint) : null,
				cost: null,
				currency: null,
				address: null
			});
		}

		// Cap at 15 to avoid flooding the chat with chips
		return suggestions.slice(0, 15);
	}

	function inferType(title: string, desc: string): string {
		const t = (title + ' ' + desc).toLowerCase();
		if (
			/museum|gallery|cathedral|church|memorial|monument|castle|palace|reichstag|brandenburg|wall|history|heritage|exhibition/.test(
				t
			)
		)
			return 'sightseeing';
		if (
			/restaurant|café|cafe|food|lunch|dinner|brunch|eat|curry|döner|doner|market|beer|bar|biergarten|brewery|cocktail|wine/.test(
				t
			)
		)
			return 'food';
		if (/train|bus|flight|boat|cruise|bike|cycle|transport|airport|ferry|tram/.test(t))
			return 'transport';
		if (/hotel|hostel|accommodation|stay|check.?in/.test(t)) return 'accommodation';
		if (/park|garden|walk|stroll|picnic|relax|tiergarten|tempelhofer/.test(t)) return 'rest';
		if (/shop|shopping|mall|store|boutique/.test(t)) return 'shopping';
		return 'activity';
	}

	function inferTime(prefix: string): string | null {
		const p = prefix.toLowerCase();
		if (/morning|early/.test(p)) return '09:00';
		if (/lunch|midday|noon/.test(p)) return '12:00';
		if (/afternoon/.test(p)) return '14:00';
		if (/evening|dinner|sunset|night/.test(p)) return '18:00';
		return null;
	}

	function stripJsonBlocks(content: string): string {
		// The chips below the message already represent the proposals; what
		// they parse out of the reply must not also show as raw JSON.
		return aiStripProposalBlocks(content);
	}

	// Phase 1.2: serialize the current plan items into a compact context block
	// so the model has real item_ids for update/delete suggestions without a
	// get-trip-plan RPC round-trip on every turn. Returns '' when there are no
	// items, so empty plans don't add noise. The plan page sets
	// current_plan_items in the ai-drawer store; we only re-send when the set
	// of item ids changes (tracked by the caller via planSig for the trip, and
	// here by a separate signature so intra-trip edits are captured).
	function serializeCurrentPlan(items: unknown): string {
		return aiSerializeCurrentPlan(items);
	}

	// Phase 1.4: a create suggestion is "already added" if its title+day match
	// an item in the current plan — so reloaded conversations can't double-add.
	// Update/delete suggestions match by item_id.
	function isSuggestionAlreadyInPlan(sug: ParsedSuggestion): boolean {
		return aiIsSuggestionAlreadyInPlan(sug, pageContext.current_plan_items);
	}

	// ponytail: intercept clicks on links inside rendered assistant messages so
	// internal app links use SPA navigation (goto) instead of a full page reload.
	// External links are left to the browser (open in a new tab). The markdown
	// renderer is shared with the journal, so we handle this at the container
	// level via event delegation rather than modifying the shared util.
	function handleLinkClick(e: MouseEvent) {
		const target = e.target as HTMLElement | null;
		const anchor = target?.closest('a');
		if (!anchor) return;
		const href = anchor.getAttribute('href');
		if (!href) return;
		// Only intercept internal path links (not mailto/tel/external/http(s)).
		if (href.startsWith('/') && !href.startsWith('//')) {
			e.preventDefault();
			goto(href);
		} else if (/^(https?:)?\/\//i.test(href)) {
			// Leave the app in a new tab: the drawer and its conversation stay open.
			e.preventDefault();
			window.open(href, '_blank', 'noopener,noreferrer');
		}
	}

	async function onAcceptSuggestion(sug: ParsedSuggestion, opts?: { quiet?: boolean }) {
		// Navigate suggestions open an in-app route directly (no handler needed);
		// everything else dispatches to the registered per-target handler.
		if (sug.target === 'navigate' && sug.href) {
			goto(sug.href);
			return;
		}
		const handler = aiDrawer.getHandlerForSuggestion(sug);
		if (handler) {
			await handler(sug, opts);
			return;
		}
		// No page handler: the trip-create chip still goes through, because
		// creating a trip needs no page.
		if (isTripCreateSuggestion(sug)) await acceptTripCreate(sug);
	}

	// Creating a trip from the assistant's chip, on any page. The trips page
	// has its own handler (it also refreshes its list and handles update /
	// approve / reject); everywhere else this is what makes the chip the
	// assistant offers on every page actually work — without it the chip was
	// parsed and then silently not rendered, leaving "accept the suggestion
	// below" above nothing.
	async function acceptTripCreate(sug: ParsedSuggestion) {
		try {
			const created = await createTripFromSuggestion(sug);
			const outcome = createdTripOutcome(created);
			const message = t(
				outcome.key,
				outcome.count !== undefined ? { count: outcome.count } : undefined
			);
			if (outcome.kind === 'warning') toast.warning(message);
			else toast.success(message);
			// The plan page is where the itinerary lives; land there.
			if (created.tripId) await goto(`/dashboard/travel/${created.tripId}/plan`);
		} catch (err) {
			console.error('AI trip suggestion failed:', err);
			toast.error(t('travel.saveTripFailed'));
		}
	}

	// Whether a suggestion can be acted on here: a navigate chip, a target
	// this page registered a handler for, or the page-independent trip-create.
	function isAcceptableSuggestion(sug: ParsedSuggestion): boolean {
		return (
			sug.target === 'navigate' ||
			aiDrawer.getHandlerForSuggestion(sug) !== undefined ||
			isTripCreateSuggestion(sug)
		);
	}

	// A chip that "Add all" can take: a new plan item, on a page that can add it.
	function isAddableCreate(sug: ParsedSuggestion): boolean {
		return (
			(sug.action ?? 'create') === 'create' &&
			(sug.target ?? 'plan_item') === 'plan_item' &&
			aiDrawer.getHandlerForSuggestion(sug) !== undefined
		);
	}

	// "Add all" takes every new plan item of a message as the model proposed it,
	// one after another. Items already in the plan are skipped, and the check
	// runs before each add because the plan page refreshes its items after
	// every insert. The message index it is working on, or null.
	let addingAllTo = $state<number | null>(null);

	async function addAllChips(msgIdx: number, list: ParsedSuggestion[]) {
		if (addingAllTo !== null) return;
		addingAllTo = msgIdx;
		const addedNow: ParsedSuggestion[] = [];
		let failed = 0;
		try {
			for (let idx = 0; idx < list.length; idx++) {
				const sug = list[idx];
				if (
					!isAddableCreate(sug) ||
					chipAdded.has(chipKey(msgIdx, idx)) ||
					isSuggestionAlreadyInPlan(sug) ||
					aiIsSuggestionAlreadyInPlan(sug, addedNow)
				) {
					continue;
				}
				try {
					await onAcceptSuggestion(sug, { quiet: true });
					chipAdded = new Set([...chipAdded, chipKey(msgIdx, idx)]);
					addedNow.push(sug);
				} catch (err) {
					failed++;
					console.warn('Add all: could not add a suggestion', err);
				}
			}
		} finally {
			addingAllTo = null;
		}
		if (addedNow.length > 0) toast.success(t('ai.addedToPlan', { count: addedNow.length }));
		if (failed > 0) toast.error(t('ai.addSomeFailed', { count: failed }));
	}

	// === Expandable suggestion chips ===

	function chipKey(msgIdx: number, sugIdx: number): string {
		return `${msgIdx}-${sugIdx}`;
	}

	function toggleChip(key: string, sug: ParsedSuggestion) {
		if (expandedChips.has(key)) {
			expandedChips.delete(key);
			expandedChips = new Set(expandedChips);
		} else {
			expandedChips = new Set([...expandedChips, key]);
			// Initialize edit state from the AI suggestion
			if (!chipEdits[key]) {
				chipEdits[key] = {
					day: sug.day ?? 1,
					time: sug.time ?? null,
					noTime: !sug.time,
					cost: sug.cost ?? null,
					currency: sug.currency ?? null,
					type: sug.type ?? 'activity',
					address: sug.address ?? null
				};
			}
			// Background geocode if address exists but no coordinates
			if (sug.address && !chipGeocoding.has(key)) {
				chipGeocoding = new Set([...chipGeocoding, key]);
				geocodeAddress(sug.address).then(() => {
					chipGeocoding.delete(key);
					chipGeocoding = new Set(chipGeocoding);
				});
			}
		}
	}

	async function geocodeAddress(address: string): Promise<{ lat: number; lng: number } | null> {
		try {
			const { getPeliasEndpoint } = await import('$lib/services/external/pelias.service');
			const endpoint = await getPeliasEndpoint();
			const res = await fetch(`${endpoint}/v1/search?text=${encodeURIComponent(address)}&size=1`, {
				headers: { Accept: 'application/json' }
			});
			const data = await res.json();
			const feat = data.features?.[0];
			if (feat?.geometry?.coordinates) {
				return { lat: feat.geometry.coordinates[1], lng: feat.geometry.coordinates[0] };
			}
		} catch {
			// best-effort
		}
		return null;
	}

	async function confirmAddChip(key: string, sug: ParsedSuggestion) {
		const edit = chipEdits[key];
		if (!edit) return;
		const modified: ParsedSuggestion = {
			...sug,
			day: edit.day,
			time: edit.noTime ? null : edit.time,
			cost: edit.cost,
			currency: edit.currency,
			type: edit.type,
			address: edit.address
		};
		await onAcceptSuggestion(modified);
		chipAdded = new Set([...chipAdded, key]);
		expandedChips.delete(key);
		expandedChips = new Set(expandedChips);
	}

	async function send() {
		if (!input.trim() || isSending) return;
		const ok = await ensureConnected();
		if (!ok) return;

		const userMsg = input.trim();
		lastUserMsg = userMsg;
		input = '';
		isSending = true;

		// Lazily start a new conversation if none is active
		if (!activeConversationId) {
			try {
				activeConversationId = await chatService!.startChat(CHATBOT, NAMESPACE);
			} catch (err: any) {
				connectionError = err?.message ?? String(err);
				isSending = false;
				return;
			}
		}

		// ponytail: pageContext is a STRING identifier (e.g. 'plan') that the
		// supervisor uses to look up a PageProfile. Trip context data has to
		// travel in the message body because pageContext is not an object.
		//
		// Context is injected on EVERY turn (not just the first message) so the
		// model never drifts: user_language is always sent to prevent the
		// documented bug where it reverts to the trip-title's language, and the
		// full TRIP CONTEXT block is re-sent whenever the underlying trip/cities
		// change (switching trips mid-conversation) so the model stays accurate.
		const userMsgCount = messages.filter((m) => m.role === 'user').length;
		const isFirstUserMessage = userMsgCount === 0;
		const inPlanMode = pageContext.page === 'plan';
		const userLang = (get(currentLocale) as string) || 'en';

		// Signature of the plan context; if it changed since the last send we
		// re-inject the full block instead of a compact hint.
		const planSig = [
			pageContext.trip_id ?? '',
			pageContext.trip_title ?? '',
			pageContext.num_days ?? '',
			pageContext.primary_city ?? '',
			pageContext.home_city ?? ''
		].join('|');
		const contextChanged = planSig !== lastSentPlanSig;
		const fullContextNeeded = isFirstUserMessage || (inPlanMode && contextChanged);

		const headers: string[] = [];
		if (inPlanMode) {
			const tripBlock = [
				`[TRIP CONTEXT]`,
				`trip_id=${pageContext.trip_id ?? ''}`,
				`trip_title=${pageContext.trip_title ?? ''}`,
				`start=${pageContext.trip_dates?.start ?? ''}`,
				`end=${pageContext.trip_dates?.end ?? ''}`,
				`num_days=${pageContext.num_days ?? ''}`,
				`primary_city=${pageContext.primary_city ?? ''}`,
				`home_city=${pageContext.home_city ?? ''}`,
				`user_language=${userLang}`
			].join('; ');
			// Full block on first message or when context changed; compact hint
			// otherwise (the conversation already has the static fields).
			headers.push(
				fullContextNeeded
					? tripBlock
					: `[TRIP] trip_id=${pageContext.trip_id ?? ''}; user_language=${userLang}`
			);
			// Phase 1.2: inject the current plan so the model can emit
			// update/delete suggestions with real item_ids without a round-trip
			// to the get-trip-plan RPC. Only when changed & non-empty.
			const planBlock = serializeCurrentPlan(pageContext.current_plan_items);
			if (planBlock) headers.push(planBlock);
		} else if (isFirstUserMessage) {
			// First message on a non-plan page: minimal lang hint.
			headers.push(`[LANG] user_language=${userLang}`);
		} else {
			// Subsequent non-plan turns: still keep the language pinned so the
			// model doesn't drift back to the conversation/history language.
			headers.push(`[LANG] user_language=${userLang}`);
		}
		lastSentPlanSig = planSig;

		const msgToSend = headers.length ? `${headers.join('\n')}\n\n${userMsg}` : userMsg;

		messages = [...messages, { role: 'user', content: userMsg }];
		messages = [...messages, { role: 'assistant', content: '...' }];
		scrollToBottom();

		// Notify onboarding (and any listener) that the user engaged with the
		// assistant for the first time, so the "Try the AI assistant" checklist
		// step can be marked complete.
		if (isFirstUserMessage) {
			window.dispatchEvent(new CustomEvent('ai-first-message'));
		}

		try {
			await chatService!.sendMessage(
				msgToSend,
				undefined,
				pageContext.page // 'default' | 'plan'
			);
			// Refresh conversation list after first successful turn
			if (conversations.length === 0 || conversations[0]?.id !== activeConversationId) {
				loadConversations();
			}
		} catch (err: any) {
			console.error('Send failed:', err);
			messages = [
				...messages.filter((m) => m.content !== '...'),
				{ role: 'assistant', content: t('ai.connectionError') }
			];
			isSending = false;
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			send();
		}
	}

	// Auto-grow the textarea up to a max height, so multi-line prompts wrap
	// instead of scrolling. Reset to 1 row when emptied.
	function autosizeTextarea() {
		if (!inputEl) return;
		inputEl.style.height = 'auto';
		inputEl.style.height = `${Math.min(inputEl.scrollHeight, 128)}px`;
	}

	// Escape closes the drawer (focus-trap only handles Tab, by design). Bound
	// via <svelte:window> so it works regardless of focus within the drawer.
	function handleDrawerKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && isOpen) {
			e.preventDefault();
			aiDrawer.close();
		}
	}

	// Retry the last message after a transient (network) error: drop the error
	// bubble, restore the message into the input, and resend.
	async function retryLast() {
		if (!lastUserMsg || isSending) return;
		// Remove the trailing error assistant message so the retry reads cleanly.
		messages = messages.filter(
			(m, idx) =>
				!(
					idx === messages.length - 1 &&
					m.role === 'assistant' &&
					(m.content === t('ai.error') ||
						m.content === t('ai.connectionError') ||
						m.content === t('ai.rateLimited'))
				)
		);
		errorKind = null;
		errorReason = null;
		input = lastUserMsg;
		await send();
	}

	// Whether the input should be disabled (quota/rate-limit hit — no point
	// letting the user type until the window resets).
	let inputDisabled = $derived(
		isSending || isConnecting || errorKind === 'quota' || errorKind === 'rate_limited'
	);

	// Suggestion chips for empty state — page-aware where possible so the
	// prompt reflects the surface the user is on rather than only generic
	// history questions.
	const dataSuggestions = [
		() => t('ai.suggestions.countries'),
		() => t('ai.suggestions.recentTrips'),
		() => t('ai.suggestions.cities'),
		() => t('ai.suggestions.tripCount')
	];

	const planSuggestions = $derived([
		t('ai.suggestions.planItinerary', {
			city: pageContext.primary_city || pageContext.trip_title || 'this trip'
		}),
		t('ai.suggestions.planRestaurants'),
		t('ai.suggestions.planFree')
	]);

	// ponytail: per-surface prompts. These seed the assistant with the current
	// screen in mind (statistics spike, trip summary, …). Falls back to the
	// generic data-analysis chips for unknown pages.
	const pageSuggestions = $derived.by<string[]>(() => {
		switch (pageContext.page) {
			case 'statistics':
				return [
					t('ai.suggestions.statsSpike'),
					t('ai.suggestions.statsTopMode'),
					t('ai.suggestions.statsSummary')
				];
			case 'trips':
				return [
					t('ai.suggestions.tripsSummary'),
					t('ai.suggestions.tripsDraft'),
					t('ai.suggestions.countries')
				];
			case 'journal':
				return [t('ai.suggestions.journalRecent'), t('ai.suggestions.cities')];
			default:
				return dataSuggestions.map((f) => f());
		}
	});

	function useSuggestion(text: string) {
		input = text;
		send();
	}
</script>

<svelte:window onkeydown={handleDrawerKeydown} />

{#if isOpen}
	<!-- Backdrop (mobile only) -->
	<button
		type="button"
		class="fixed inset-0 z-40 bg-black/50 md:hidden"
		aria-label={t('common.actions.close')}
		onclick={() => aiDrawer.close()}
		transition:fade={{ duration: 150 }}
	></button>

	<!-- Drawer: bottom-sheet on mobile (md:hidden layout), right-side panel on
	     desktop. The grabber handle (mobile only) drives drag-to-dismiss.
	     Plain div + role=dialog — an <aside> would trip the a11y lint because
	     role=dialog is interactive while <aside> is not. -->
	<div
		use:focusTrap={true}
		role="dialog"
		tabindex="-1"
		aria-modal="true"
		aria-label={t('ai.title')}
		onpointerdown={onSheetPointerDown}
		onpointermove={onSheetPointerMove}
		onpointerup={onSheetPointerUp}
		onpointercancel={onSheetPointerUp}
		class="bg-card border-border fixed z-50 flex flex-col shadow-2xl transition-transform duration-200 {isDraggingSheet
			? '!transition-none'
			: ''} inset-x-0 top-auto bottom-0 max-h-[90vh] w-full rounded-t-2xl border-t md:inset-y-0 md:top-0 md:right-0 md:left-auto md:max-h-none md:w-[28rem] md:rounded-none md:border-0 md:border-l lg:w-[32rem]"
		style="transform: translateY({sheetDragY}px)"
		transition:fly={{ duration: 250, y: 24 }}
	>
		<!-- Grabber handle (mobile only) — drag down to dismiss -->
		<div
			data-grabber
			class="flex shrink-0 cursor-grab justify-center pt-2 active:cursor-grabbing md:hidden"
			aria-hidden="true"
		>
			<span class="bg-muted h-1.5 w-10 rounded-full"></span>
		</div>

		<!-- Header -->
		<header class="border-border flex items-center justify-between border-b p-3">
			<div class="flex min-w-0 items-center gap-2">
				<!-- Mode icon: route-aware (plan vs. data analysis) -->
				{#if pageContext.page === 'plan'}
					<Map class="text-primary h-4 w-4 flex-shrink-0" />
				{:else}
					<Sparkles class="text-primary h-4 w-4 flex-shrink-0" />
				{/if}
				<h2 class="text-foreground shrink-0 text-sm font-semibold">{t('ai.title')}</h2>
				<span class="text-muted-foreground shrink-0 text-xs">·</span>
				<span class="text-muted-foreground truncate text-xs" title={contextLabel}>
					{contextLabel}
				</span>
			</div>
			<div class="flex items-center gap-1">
				<button
					type="button"
					class="text-muted-foreground hover:bg-muted hover:text-foreground flex min-h-[44px] min-w-[44px] items-center justify-center rounded p-1.5"
					title={t('ai.conversations')}
					aria-label={t('ai.conversations')}
					onclick={() => (showConversationList = !showConversationList)}
				>
					<MessageSquare class="h-4 w-4" />
				</button>
				<button
					type="button"
					class="text-muted-foreground hover:bg-muted hover:text-foreground flex min-h-[44px] min-w-[44px] items-center justify-center rounded p-1.5"
					title={t('ai.share')}
					aria-label={t('ai.share')}
					onclick={openSharePanel}
				>
					<Share2 class="h-4 w-4" />
				</button>
				<button
					type="button"
					class="text-muted-foreground hover:bg-muted hover:text-foreground flex min-h-[44px] min-w-[44px] items-center justify-center rounded p-1.5"
					title={t('ai.newConversation')}
					aria-label={t('ai.newConversation')}
					onclick={startNewConversation}
				>
					<Plus class="h-4 w-4" />
				</button>
				<button
					type="button"
					class="text-muted-foreground hover:bg-muted hover:text-foreground flex min-h-[44px] min-w-[44px] items-center justify-center rounded p-1.5"
					title={t('common.actions.close')}
					aria-label={t('common.actions.close')}
					onclick={() => aiDrawer.close()}
				>
					<X class="h-4 w-4" />
				</button>
			</div>
		</header>

		<!-- Conversation list (collapsible) -->
		{#if showConversationList}
			<div class="border-border max-h-64 overflow-y-auto border-b">
				{#if conversations.length === 0}
					<p class="text-muted-foreground px-4 py-3 text-xs">{t('ai.noConversations')}</p>
				{:else}
					<ul>
						{#each conversations as convo (convo.id)}
							<li
								class="border-border flex items-center gap-2 border-b px-3 py-2 text-sm last:border-0 {activeConversationId ===
								convo.id
									? 'bg-muted'
									: 'hover:bg-muted/50'}"
							>
								<button
									type="button"
									class="flex-1 text-left"
									onclick={() => loadConversation(convo.id)}
								>
									<div class="text-foreground truncate text-xs font-medium">
										{convo.title || t('ai.untitled')}
									</div>
									{#if convo.updated_at}
										<div class="text-muted-foreground text-xs">
											{new Date(convo.updated_at).toLocaleDateString()}
										</div>
									{/if}
								</button>
								<button
									type="button"
									class="text-muted-foreground hover:text-destructive p-1"
									title={t('common.actions.delete')}
									aria-label={t('common.actions.delete')}
									onclick={() => deleteConversation(convo.id)}
								>
									<Trash2 class="h-3 w-3" />
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}

		<!-- Connection error banner (initial connect failure — distinct from
		     per-turn errors which surface via errorKind below). -->
		{#if connectionError}
			<div class="border-border bg-destructive/10 border-b px-4 py-2 text-xs">
				<p class="text-destructive font-medium">{t('ai.configError')}</p>
				<p class="text-muted-foreground">{t('ai.configErrorDesc')}</p>
			</div>
		{/if}

		<!-- Daily quota strip (only when a limit is configured). Made slightly
		     larger and surfaces the reset time as visible text for discoverability. -->
		{#if dailyQuota && (dailyQuota.requests.limit > 0 || dailyQuota.tokens.limit > 0)}
			{@const reqNear =
				dailyQuota.requests.limit > 0 &&
				dailyQuota.requests.used / dailyQuota.requests.limit >= 0.8}
			{@const resets = formatResetsAt()}
			<div
				class="border-border flex items-center justify-between gap-2 border-b px-4 py-1.5 text-xs {reqNear
					? 'bg-amber-500/15'
					: ''}"
			>
				<span class="text-muted-foreground">
					{#if dailyQuota.requests.limit > 0}
						{t('ai.quota.requests', {
							used: dailyQuota.requests.used,
							limit: dailyQuota.requests.limit
						})}
					{/if}
				</span>
				<span class="text-muted-foreground flex items-center gap-2">
					{#if dailyQuota.tokens.limit > 0}
						{t('ai.quota.tokens', { used: dailyQuota.tokens.used, limit: dailyQuota.tokens.limit })}
					{:else}
						{t('ai.quota.unlimited')}
					{/if}
					{#if resets}<span class="opacity-70">· {t('ai.quota.resetsAt', { time: resets })}</span
						>{/if}
				</span>
			</div>
		{/if}

		<!-- Unified error banner: all error kinds get the same styled treatment
		     (previously quota/config were injected as plain assistant bubbles). -->
		{#if errorKind}
			{@const errColor =
				errorKind === 'network' || errorKind === 'rate_limited'
					? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
					: 'bg-destructive/10 text-destructive'}
			{@const errText =
				errorKind === 'rate_limited'
					? t('ai.rateLimited')
					: errorKind === 'quota'
						? t('ai.quota.exceeded', { time: formatResetsAt() })
						: errorKind === 'config'
							? t('ai.configErrorDesc')
							: errorKind === 'generation'
								? t('ai.generationError')
								: t('ai.connectionError')}
			<div
				class="border-border flex items-start justify-between gap-2 border-b px-4 py-2 text-xs {errColor}"
				role="alert"
			>
				<div class="min-w-0 space-y-1">
					<p>{errText}</p>
					{#if errorKind === 'generation' && !errorReason}
						<p class="text-muted-foreground">{t('ai.generationErrorHint')}</p>
					{/if}
					<!-- The cause in the provider's words. The server attaches it for
					     instance admins only; everyone else gets the texts above. -->
					{#if errorReason}
						<p class="break-words whitespace-pre-wrap">{errorReason}</p>
					{/if}
				</div>
				{#if errorKind === 'generation' ? errorCanRetry : errorKind === 'network' || errorKind === 'rate_limited'}
					<button
						type="button"
						class="shrink-0 rounded px-2 py-0.5 text-xs font-medium underline-offset-2 hover:bg-black/5 hover:underline dark:hover:bg-white/10"
						onclick={retryLast}
					>
						{t('ai.retry')}
					</button>
				{/if}
			</div>
		{/if}

		<!-- Messages -->
		<div bind:this={scrollContainer} class="flex-1 space-y-4 overflow-y-auto p-4">
			{#if isConnecting && messages.length === 0}
				<!-- Connecting state: first-time WebSocket connect, no spinner elsewhere -->
				<div
					class="text-muted-foreground flex h-full flex-col items-center justify-center gap-2 text-sm"
				>
					<Loader2 class="h-5 w-5 animate-spin" />
					<span>{t('ai.connecting')}</span>
				</div>
			{:else if messages.length === 0}
				<!-- Empty state: greeting explains what the assistant can do, then
				     page-aware suggestion chips. Shown on first open (showGreeting
				     runs via $effect on isOpen) so users get the warm welcome. -->
				<div class="space-y-3">
					<p class="text-foreground text-sm leading-relaxed">{greetingText}</p>
					<p class="text-muted-foreground text-xs">{t('ai.emptyState')}</p>
					<div class="flex flex-wrap gap-2">
						{#each pageContext.page === 'plan' ? planSuggestions : pageSuggestions as suggestion}
							<button
								type="button"
								class="border-border hover:bg-muted hover:border-primary/40 rounded-full border px-3 py-1.5 text-xs transition-colors"
								onclick={() => useSuggestion(suggestion)}
							>
								{suggestion}
							</button>
						{/each}
					</div>
				</div>
			{:else}
				{#each messages as msg, i (i)}
					{#if msg.role === 'user'}
						<div class="flex justify-end">
							<div
								class="bg-primary text-primary-foreground max-w-[80%] rounded-2xl rounded-br-sm px-4 py-2 text-sm whitespace-pre-wrap"
							>
								{msg.content}
							</div>
						</div>
					{:else}
						{@const rawSuggestions = turnSuggestions(msg)}
						{@const suggestions = rawSuggestions.filter(isAcceptableSuggestion)}
						{@const displayContent = stripJsonBlocks(msg.content)}
						{@const hasThoughts = (msg.thoughts?.length ?? 0) > 0}
						<div class="flex justify-start">
							<div class="max-w-[90%]">
								{#if hasThoughts}
									<!-- Auto-collapsed reasoning (supervisor mode). ponytail: <details>
								     is the smallest collapse UI; default closed so the chat stays readable.
								     Single chevron rotates via state because Svelte scoped CSS can't see
								     classes inside {#each} across <details>. -->
									<details
										class="border-border mb-1 rounded-md border text-xs"
										open={false}
										ontoggle={(e) => {
											openThoughts = {
												...openThoughts,
												[i]: (e.currentTarget as HTMLDetailsElement).open
											};
										}}
									>
										<summary
											class="text-muted-foreground hover:bg-muted flex cursor-pointer list-none items-center gap-1 px-2 py-1 text-xs"
										>
											<Brain class="h-3 w-3" />
											{t('ai.reasoning', { count: msg.thoughts!.length })}
											{#if msg.thoughts?.find((th) => th.plan?.route?.length)?.plan?.route}
												{@const route = msg.thoughts!.find((th) => th.plan?.route?.length)!.plan!
													.route!}
												{@const usedWeb = route.includes('web')}
												{@const webToolCalled = msg.thoughts?.some(
													(th) => th.kind === 'tool_call' && th.tool_name === 'web_search'
												)}
												<span
													class="bg-muted text-foreground ml-1 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-xs font-medium"
													title={t('ai.routeTooltip')}
												>
													{#each route as agent, ri (agent)}
														{#if ri > 0}<span class="opacity-40">→</span>{/if}
														<span>{friendlyAgent(agent)}</span>
													{/each}
												</span>
												{#if usedWeb}
													<span
														class="ml-0.5 inline-flex items-center gap-0.5 text-xs {webToolCalled
															? 'text-green-600 dark:text-green-400'
															: 'text-amber-600 dark:text-amber-400'}"
														title={webToolCalled ? t('ai.webSearched') : t('ai.webNotSearched')}
													>
														{webToolCalled ? '🔍' : '⚠️'}
													</span>
												{/if}
											{/if}
											<ChevronRight
												class="ml-auto h-3 w-3 transition-transform {openThoughts[i]
													? 'rotate-90'
													: ''}"
											/>
										</summary>
										<div class="border-border space-y-1 border-t px-2 py-1.5">
											{#each msg.thoughts as thought, thoughtIdx (thoughtIdx)}
												<div class="text-muted-foreground flex items-start gap-1.5">
													{#if thought.kind === 'tool_call'}
														<Wrench class="mt-0.5 h-3 w-3 flex-shrink-0" />
														<div class="min-w-0 flex-1">
															<span class="text-foreground font-medium">{thought.tool_name}</span>
															{#if thought.tool_args != null}
																<code class="block text-xs break-all whitespace-pre-wrap opacity-70"
																	>{JSON.stringify(thought.tool_args)}</code
																>
															{/if}
														</div>
													{:else if thought.kind === 'plan' && thought.plan}
														<Sparkles class="text-primary mt-0.5 h-3 w-3 flex-shrink-0" />
														<div class="min-w-0 flex-1">
															<span class="text-foreground">{t('ai.route')}:</span>
															<span class="opacity-80"
																>{thought.plan.route?.map((a) => friendlyAgent(a)).join(' → ') ||
																	'—'}</span
															>
															{#if thought.plan.sub_questions?.length}
																<ul class="mt-0.5 list-disc pl-4 text-xs opacity-70">
																	{#each thought.plan.sub_questions as q}
																		<li>{q}</li>
																	{/each}
																</ul>
															{/if}
														</div>
													{:else if thought.kind === 'reasoning'}
														<Brain class="mt-0.5 h-3 w-3 flex-shrink-0" />
														<div class="min-w-0 flex-1 break-words whitespace-pre-wrap opacity-80">
															{thought.delta}
														</div>
													{:else if thought.kind === 'tool_result'}
														<Check class="mt-0.5 h-3 w-3 flex-shrink-0" />
														<div class="min-w-0 flex-1 break-words whitespace-pre-wrap opacity-70">
															{thought.delta}
														</div>
													{/if}
												</div>
											{/each}
										</div>
									</details>
								{/if}
								<div
									role="presentation"
									onclick={handleLinkClick}
									aria-live="polite"
									aria-atomic="false"
									class="prose prose-sm dark:prose-invert bg-muted text-foreground overflow-hidden rounded-2xl rounded-bl-sm px-4 py-2 text-sm"
								>
									{#if msg.content === '...'}
										<div class="text-muted-foreground flex items-center gap-2 py-0.5 text-sm">
											<Loader2 class="h-4 w-4 animate-spin" />
											{#if msg.streamingStep}
												<span>{friendlyStep(msg.streamingStep)}</span>
											{/if}
										</div>
									{:else}
										<!-- eslint-disable-next-line svelte/no-at-html-tags -->
										{@html renderMarkdown(displayContent)}
										{#if msg.streamingStep}
											<div
												class="text-muted-foreground not-prose mt-1.5 flex items-center gap-1.5 border-t border-current/10 pt-1.5 text-xs"
											>
												<Loader2 class="h-3 w-3 animate-spin" />
												{friendlyStep(msg.streamingStep)}
											</div>
										{/if}
									{/if}
								</div>
								{#if msg.queryResults && msg.queryResults.length > 0 && msg.content !== '...'}
									{@const totalRows = msg.queryResults.reduce((n, qr) => n + qr.rowCount, 0)}
									<!-- One aggregated chip; clicking expands the per-query detail. Same
									     <details>-plus-chevron pattern as the reasoning panel above. -->
									<details class="mt-1">
										<summary
											class="bg-muted text-muted-foreground hover:bg-muted inline-flex cursor-pointer list-none items-center gap-1 rounded-full px-2 py-0.5 text-xs"
											ontoggle={(e) => {
												openQueries = {
													...openQueries,
													[i]: (e.currentTarget as HTMLDetailsElement).open
												};
											}}
										>
											{t('ai.rowsReturned', { count: totalRows })}
											<ChevronRight
												class="h-3 w-3 transition-transform {openQueries[i] ? 'rotate-90' : ''}"
											/>
										</summary>
										<ul class="text-muted-foreground mt-1 space-y-0.5 px-1 text-xs">
											{#each msg.queryResults as qr}
												<li class="flex items-baseline gap-2">
													<span class="min-w-0 flex-1 truncate" title={qr.summary || qr.query}>
														{qr.summary || qr.query}
													</span>
													<span class="shrink-0"
														>{t('ai.rowsReturned', { count: qr.rowCount })}</span
													>
												</li>
											{/each}
										</ul>
									</details>
								{/if}
								{#if msg.content !== '...' && !(isSending && i === messages.length - 1)}
									{@const sources = linkedSites(displayContent)}
									{#if sources.length > 0}
										<div class="mt-1 flex flex-wrap items-center gap-1">
											<span class="text-muted-foreground text-xs">{t('ai.sources')}</span>
											{#each sources.slice(0, 6) as source (source.host)}
												<a
													href={source.url}
													target="_blank"
													rel="noopener noreferrer"
													class="bg-muted text-muted-foreground hover:text-foreground inline-block max-w-48 truncate rounded-full px-2 py-0.5 text-xs transition-colors"
												>
													{source.host}
												</a>
											{/each}
											{#if sources.length > 6}
												<span class="text-muted-foreground text-xs">+{sources.length - 6}</span>
											{/if}
										</div>
									{/if}
								{/if}
								{#if suggestions.length > 0 && msg.content !== '...'}
									{@const addable = suggestions
										.map((sug, idx) => ({ sug, idx }))
										.filter(
											({ sug, idx }) =>
												isAddableCreate(sug) &&
												!chipAdded.has(chipKey(i, idx)) &&
												!isSuggestionAlreadyInPlan(sug)
										)}
									{#if addable.length > 1 || addingAllTo === i}
										<div class="mb-0.5 flex justify-end">
											<button
												type="button"
												class="text-primary hover:bg-primary/20 inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50"
												disabled={addingAllTo !== null}
												onclick={() => addAllChips(i, suggestions)}
											>
												{#if addingAllTo === i}
													<Loader2 class="h-3 w-3 animate-spin" />
												{:else}
													<ListChecks class="h-3 w-3" />
												{/if}
												{t('ai.addAll', { count: addable.length })}
											</button>
										</div>
									{/if}
									<div class="mt-1.5 flex flex-col gap-1.5">
										{#each suggestions as sug, sugIdx (sugIdx)}
											{@const action = sug.action ?? 'create'}
											{@const key = chipKey(i, sugIdx)}
											{@const isExpanded = expandedChips.has(key)}
											{@const isAdded = chipAdded.has(key) || isSuggestionAlreadyInPlan(sug)}
											{@const chipClass =
												action === 'delete' || action === 'reject'
													? 'bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400'
													: action === 'update'
														? 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-400'
														: action === 'approve'
															? 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
															: isAdded
																? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
																: 'bg-primary/10 hover:bg-primary/20 text-primary'}
											{@const Icon =
												action === 'delete' || action === 'reject'
													? Trash2
													: action === 'update'
														? Pencil
														: action === 'approve'
															? Check
															: isAdded
																? Check
																: Plus}
											{@const label =
												action === 'delete'
													? sug.reason || t('ai.deleteItem')
													: action === 'reject'
														? sug.reason || t('ai.reject')
														: action === 'approve'
															? `${t('ai.approve')}: ${sug.title}`
															: action === 'update'
																? `${t('ai.update')}: ${sug.changes?.title ?? sug.reason ?? sug.title}`
																: sug.title}

											{#if action === 'create' && !isAdded && (sug.target ?? 'plan_item') === 'plan_item'}
												<!-- Expandable create chip: click to expand, adjust day/time, then add -->
												<button
													type="button"
													title={sug.reason ?? ''}
													class="{chipClass} inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors"
													onclick={() => toggleChip(key, sug)}
												>
													<Icon class="h-3 w-3 flex-shrink-0" />
													<span class="min-w-0 flex-1 truncate">{label}</span>
													{#if sug.address}
														<span
															class="text-muted-foreground max-w-[40%] flex-shrink-0 truncate text-xs"
															>📍 {sug.address}</span
														>
													{/if}
												</button>
												{#if isExpanded}
													{@const edit = chipEdits[key]}
													<div class="bg-muted/50 border-border ml-4 rounded-lg border p-2.5">
														<div class="mb-2 flex items-center gap-2 text-xs">
															<span class="text-foreground truncate font-medium">{sug.title}</span>
															{#if chipGeocoding.has(key)}
																<Loader2 class="text-muted-foreground h-3 w-3 animate-spin" />
															{/if}
														</div>
														{#if edit}
															<div class="space-y-2">
																<div class="flex flex-wrap items-center gap-2">
																	<label
																		class="text-muted-foreground flex items-center gap-1 text-xs"
																	>
																		{t('common.day')}:
																		<select
																			bind:value={edit.day}
																			class="border-border bg-card min-h-[32px] rounded border px-2 py-1 text-xs"
																		>
																			{#each Array.from({ length: (pageContext.num_days as number) || 3 }, (_, idx) => idx + 1) as dayNum}
																				<option value={dayNum}>{t('common.day')} {dayNum}</option>
																			{/each}
																		</select>
																	</label>
																	<label
																		class="text-muted-foreground flex items-center gap-1 text-xs"
																	>
																		{t('ai.time')}:
																		<input
																			type="time"
																			bind:value={edit.time}
																			disabled={edit.noTime}
																			class="border-border bg-card min-h-[32px] rounded border px-2 py-1 text-xs disabled:opacity-40"
																		/>
																	</label>
																	<label
																		class="text-muted-foreground flex items-center gap-1 text-xs"
																	>
																		<input
																			type="checkbox"
																			bind:checked={edit.noTime}
																			class="h-3.5 w-3.5"
																		/>
																		{t('ai.noTime')}
																	</label>
																</div>
																<div class="flex flex-wrap items-center gap-2">
																	<label
																		class="text-muted-foreground flex items-center gap-1 text-xs"
																	>
																		{t('ai.type')}:
																		<select
																			bind:value={edit.type}
																			class="border-border bg-card min-h-[32px] rounded border px-2 py-1 text-xs"
																		>
																			{#each ['sightseeing', 'food', 'activity', 'transport', 'accommodation', 'rest', 'shopping'] as typ}
																				<option value={typ}>{typ}</option>
																			{/each}
																		</select>
																	</label>
																	<label
																		class="text-muted-foreground flex items-center gap-1 text-xs"
																	>
																		{t('ai.cost')}:
																		<input
																			type="number"
																			bind:value={edit.cost}
																			step="0.01"
																			placeholder="0"
																			class="border-border bg-card min-h-[32px] w-20 rounded border px-2 py-1 text-xs"
																		/>
																		<input
																			type="text"
																			bind:value={edit.currency}
																			placeholder="€"
																			class="border-border bg-card min-h-[32px] w-12 rounded border px-2 py-1 text-xs"
																		/>
																	</label>
																</div>
																<div>
																	<input
																		type="text"
																		bind:value={edit.address}
																		placeholder={t('ai.addressPlaceholder') || 'Address'}
																		class="border-border bg-card min-h-[32px] w-full rounded border px-2 py-1 text-xs"
																	/>
																</div>
																<div class="flex items-center justify-end gap-1.5 pt-1">
																	<button
																		type="button"
																		onclick={() => toggleChip(key, sug)}
																		class="text-muted-foreground hover:text-foreground min-h-[36px] rounded px-3 py-1 text-xs"
																	>
																		{t('common.actions.cancel')}
																	</button>
																	<button
																		type="button"
																		onclick={() => confirmAddChip(key, sug)}
																		class="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex min-h-[36px] items-center gap-1 rounded px-3 py-1 text-xs font-medium"
																	>
																		<Plus class="h-3 w-3" />
																		{t('ai.addToDay', { day: edit.day })}
																	</button>
																</div>
															</div>
														{/if}
													</div>
												{/if}
											{:else}
												<!-- Delete/Update/Added chips: one-click action (no expand) -->
												<button
													type="button"
													title={sug.reason ?? ''}
													class="{chipClass} inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors"
													onclick={() => !isAdded && onAcceptSuggestion(sug)}
													disabled={isAdded}
												>
													<Icon class="h-3 w-3 flex-shrink-0" />
													<span class="min-w-0 flex-1 truncate">{label}</span>
													{#if action === 'create' && isAdded}
														<span class="flex-shrink-0 text-xs text-emerald-600">✓</span>
													{/if}
												</button>
											{/if}
										{/each}
									</div>
								{/if}
								{#if looksLikeUnparsedProposal(msg.content, rawSuggestions)}
									<p class="text-muted-foreground mt-1.5 text-xs italic">
										{t('ai.parseFailed')}
									</p>
								{/if}
								{#if msg.truncated}
									<p class="text-muted-foreground mt-1.5 text-xs italic">
										{t('ai.truncated')}
									</p>
								{/if}
								{#if msg.verify && msg.verify.grounding_ok === false}
									<p class="text-muted-foreground mt-1.5 text-xs italic">
										{t('ai.verifyFailed')}
									</p>
								{/if}
								{#if msg.content !== '...'}
									<div class="mt-1 flex items-center gap-2">
										<button
											type="button"
											class="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs transition-colors"
											onclick={() => copyMessage(i)}
										>
											{#if copiedIdx === i}
												<Check class="h-3 w-3" /> {t('ai.copied')}
											{:else}
												<Copy class="h-3 w-3" /> {t('ai.copy')}
											{/if}
										</button>
									</div>
								{/if}
							</div>
						</div>
					{/if}
				{/each}
			{/if}
		</div>

		<!-- A proposed write awaiting the user's answer (Fluxbase
			     2026.12.4+, chatbot @fluxbase:confirm-actions). Nothing runs
			     until the user approves here. -->
		{#if pendingConfirmation}
			<div class="border-border mx-3 mb-2 rounded-lg border bg-amber-500/10 p-3 text-sm">
				<p class="font-medium">
					{#if confirmationSummary}
						{t(confirmationSummary.key, confirmationSummary.params)}
					{:else}
						{t('ai.confirmationTitle', {
							tool: pendingConfirmation.tool_name ?? 'invoke_rpc'
						})}
					{/if}
				</p>
				{#if pendingConfirmation.reason}
					<p class="text-muted-foreground mt-1 text-xs">{pendingConfirmation.reason}</p>
				{/if}
				{#if confirmationSummary && confirmationSummary.items.length > 0}
					<ul class="text-muted-foreground mt-2 list-inside list-disc space-y-0.5 text-xs">
						{#each confirmationSummary.items as item, idx (idx)}
							<li>{confirmationItemLine(item, t)}</li>
						{/each}
					</ul>
				{/if}
				<div class="mt-2 flex gap-2">
					<button
						type="button"
						class="bg-primary text-primary-foreground rounded-lg px-3 py-1.5 text-xs font-medium"
						onclick={() => answerConfirmation(true)}
					>
						{t('ai.confirmApprove')}
					</button>
					<button
						type="button"
						class="border-border text-muted-foreground rounded-lg border px-3 py-1.5 text-xs"
						onclick={() => answerConfirmation(false)}
					>
						{t('ai.confirmDecline')}
					</button>
				</div>
			</div>
		{/if}

		<!-- Input -->
		<div
			class="border-border relative flex items-end gap-2 border-t p-3"
			style="padding-bottom: calc(0.75rem + env(safe-area-inset-bottom))"
		>
			<textarea
				bind:value={input}
				bind:this={inputEl}
				onkeydown={handleKeydown}
				oninput={autosizeTextarea}
				rows="1"
				maxlength="4000"
				placeholder={t('ai.placeholder')}
				aria-label={t('ai.placeholder')}
				class="border-border focus:ring-primary max-h-32 flex-1 resize-none rounded-lg border bg-transparent px-3 py-2 text-sm leading-relaxed focus:ring-2 focus:outline-none"
				disabled={inputDisabled}></textarea>
			{#if input.length > 500}
				<span class="text-muted-foreground pb-2.5 text-xs tabular-nums">
					{input.length}/4000
				</span>
			{/if}
			{#if isSending}
				<button
					type="button"
					onclick={stopGeneration}
					aria-label={t('ai.stop')}
					title={t('ai.stop')}
					class="bg-destructive hover:bg-destructive/90 text-destructive-foreground inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg transition-colors"
				>
					<Square class="h-4 w-4" />
				</button>
			{:else}
				<button
					type="button"
					onclick={send}
					disabled={inputDisabled || !input.trim()}
					aria-label={t('common.actions.send') || 'Send'}
					class="bg-primary hover:bg-primary/90 text-primary-foreground inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-50"
				>
					<Send class="h-4 w-4" />
				</button>
			{/if}
		</div>
	</div>
{/if}

{#if shareOpen}
	<!-- Backdrop -->
	<button
		type="button"
		class="fixed inset-0 z-[60] bg-black/50"
		aria-label={t('common.ui.closeSharePanel')}
		onclick={() => (shareOpen = false)}
		transition:fade={{ duration: 150 }}
	></button>

	<!-- Share modal -->
	<div
		class="bg-card border-border fixed inset-y-0 right-0 z-[70] flex w-full max-w-2xl flex-col border-l shadow-2xl"
		transition:slide={{ duration: 250 }}
	>
		<header class="border-border flex items-center justify-between border-b p-3">
			<div class="flex items-center gap-2">
				<Share2 class="text-primary h-4 w-4" />
				<h2 class="text-foreground text-sm font-semibold">{t('ai.shareTitle')}</h2>
			</div>
			<div class="flex items-center gap-2">
				<button
					type="button"
					class="border-border text-foreground hover:bg-muted inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs"
					onclick={downloadShareText}
				>
					{t('ai.download') || 'Download'}
				</button>
				<button
					type="button"
					class="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs"
					onclick={copyShareText}
				>
					{#if shareCopied}
						<Check class="h-3 w-3" /> {t('ai.copied')}
					{:else}
						<Copy class="h-3 w-3" /> {t('ai.copyAll')}
					{/if}
				</button>
				<button
					type="button"
					class="text-muted-foreground hover:bg-muted hover:text-foreground rounded p-1.5"
					onclick={() => (shareOpen = false)}
				>
					<X class="h-4 w-4" />
				</button>
			</div>
		</header>
		<div class="flex-1 overflow-auto p-3">
			<textarea
				readonly
				value={shareText}
				class="border-border bg-background text-foreground h-full w-full resize-none rounded-md border p-3 font-mono text-xs"
				onclick={(e) => (e.target as HTMLTextAreaElement).select()}></textarea>
		</div>
		<div class="border-border text-muted-foreground border-t p-2 text-center text-xs">
			{t('ai.shareHint')}
		</div>
	</div>
{/if}
