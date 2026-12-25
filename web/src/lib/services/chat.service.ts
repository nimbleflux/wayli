/**
 * Chat Service
 *
 * Frontend service for interacting with Fluxbase AI chatbots.
 * Uses WebSocket-based streaming for real-time chat interactions.
 */

import { FluxbaseAIChat, type AIChatOptions } from '@nimbleflux/fluxbase-sdk';
import { fluxbase } from '$lib/fluxbase';
import { config } from '$lib/config';

// Conversation history types (matching Fluxbase SDK when updated)
export interface AIUserConversationSummary {
	id: string;
	chatbot: string;
	namespace: string;
	title: string | null;
	preview: string | null;
	message_count: number;
	created_at: string;
	updated_at: string;
}

export interface AIUserMessage {
	id: string;
	role: 'user' | 'assistant';
	content: string;
	timestamp: string;
	query_results?: Array<{
		query: string;
		summary: string;
		row_count: number;
		data: Record<string, unknown>[];
	}>;
	usage?: {
		prompt_tokens: number;
		completion_tokens: number;
		total_tokens?: number;
	};
	// Supervisor turns only: the routing plan and each specialist's own answer.
	metadata?: {
		agent_outputs?: Record<string, string>;
		[key: string]: unknown;
	};
}

export interface AIUserConversationDetail extends AIUserConversationSummary {
	messages: AIUserMessage[];
}

export interface ListConversationsOptions {
	chatbot?: string;
	namespace?: string;
	limit?: number;
	offset?: number;
}

export interface ListConversationsResult {
	conversations: AIUserConversationSummary[];
	total: number;
	has_more: boolean;
}

// Types
export interface ExecutionLog {
	id: number;
	step: string;
	message: string;
	timestamp: Date;
}

export interface ChatMessage {
	id: string;
	role: 'user' | 'assistant';
	content: string;
	timestamp: Date;
	queryResults?: QueryResultData[];
	executionLogs?: ExecutionLog[];
	usage?: UsageStats;
	isStreaming?: boolean;
}

export interface QueryResultData {
	query: string;
	summary: string;
	rowCount: number;
	data: Record<string, unknown>[];
}

export interface UsageStats {
	promptTokens: number;
	completionTokens: number;
	totalTokens?: number;
	/** Prompt tokens served from the provider's prompt cache (0 if none). */
	cachedTokens?: number;
}

/** One side of a DailyQuotaSnapshot. limit = 0 means unlimited. */
export interface QuotaUsage {
	used: number;
	limit: number;
}

/** Per-user daily quota snapshot (mirrors SDK AIDailyQuotaSnapshot). */
export interface DailyQuotaSnapshot {
	requests: QuotaUsage;
	tokens: QuotaUsage;
	/** RFC3339 timestamp of when the counters roll over to zero. */
	resetsAt?: string;
}

/** One intent rule that fired for a turn (mirrors SDK AIMatchedIntentRule). */
export interface MatchedIntentRule {
	keyword: string;
	requiredTable?: string;
	forbiddenTable?: string;
	requiredTool?: string;
	forbiddenTool?: string;
}

/** Verdict of the supervisor's verifier on an investigative turn (2026.12.4+). */
export interface TurnVerify {
	language_ok?: boolean;
	grounding_ok?: boolean;
	issues?: string[];
	repaired?: boolean;
}

/** Turn metadata surfaced through onDone (Fluxbase 2026.6.3+). */
export interface TurnExtras {
	dailyQuota?: DailyQuotaSnapshot;
	matchedIntentRules?: MatchedIntentRule[];
	/** True when the answer hit the model's token limit mid-sentence. */
	truncated?: boolean;
	/** Verifier verdict; present on investigative turns only. */
	verify?: TurnVerify;
}

/** A write the action agent wants to run, awaiting the user's answer (2026.12.4+). */
export interface ConfirmationRequest {
	confirmation_id: string;
	agent?: string;
	tool_name?: string;
	tool_args?: unknown;
	reason?: string;
}

/** One discrete piece of agent reasoning (mirrors SDK AIAgentThought). */
export interface AgentThought {
	agent: string; // supervisor|sql|kb|action|chat|synthesizer|verifier
	kind: 'plan' | 'reasoning' | 'tool_call' | 'tool_result';
	delta?: string;
	tool_name?: string;
	tool_args?: unknown;
	plan?: {
		user_language?: string;
		route?: string[];
		sub_questions?: string[];
		requires_synthesis?: boolean;
		is_investigative?: boolean;
		min_tool_calls?: number;
	};
}

export interface ChatCallbacks {
	onContent?: (delta: string, fullContent: string) => void;
	onProgress?: (step: string, message: string) => void;
	onQueryResult?: (result: QueryResultData) => void;
	onAgentThought?: (thought: AgentThought) => void;
	onDone?: (usage: UsageStats | undefined, extras?: TurnExtras) => void;
	/**
	 * A streamed answer was withdrawn (supervisor fallback or failed
	 * verification repair, Fluxbase 2026.12.4+). The accumulator is cleared
	 * so the replacement cannot mix with the withdrawn text.
	 */
	onContentReset?: () => void;
	/** A write awaits the user's answer; pass it to confirm(). */
	onConfirmationRequired?: (request: ConfirmationRequest) => void;
	// detail is the cause of a server-side failure, which the server attaches
	// for instance admins only.
	onError?: (error: string, code?: string, detail?: string) => void;
}

export interface ConversationState {
	id: string | null;
	chatbot: string;
	messages: ChatMessage[];
	isConnected: boolean;
	isLoading: boolean;
}

class ChatService {
	private chat: FluxbaseAIChat | null = null;
	private conversationId: string | null = null;
	private currentCallbacks: ChatCallbacks | null = null;
	private accumulatedContent: string = '';
	private messageIdCounter: number = 0;

	/**
	 * Connect to the chat WebSocket
	 */
	async connect(callbacks?: ChatCallbacks): Promise<void> {
		// Disconnect existing connection if any
		if (this.chat) {
			this.disconnect();
		}

		this.currentCallbacks = callbacks || null;
		this.accumulatedContent = '';

		// Get the access token
		const token = fluxbase.getAuthToken();
		if (!token) {
			throw new Error('Not authenticated. Please sign in to use the chat.');
		}

		// Build WebSocket URL from config
		const wsUrl = this.buildWsUrl();

		// Create chat instance with callbacks
		const chatOptions: AIChatOptions = {
			wsUrl,
			token,
			onContent: (delta, conversationId) => {
				this.accumulatedContent += delta;
				this.currentCallbacks?.onContent?.(delta, this.accumulatedContent);
			},
			onProgress: (step, message, conversationId) => {
				this.currentCallbacks?.onProgress?.(step, message);
			},
			onQueryResult: (query, summary, rowCount, data, conversationId) => {
				this.currentCallbacks?.onQueryResult?.({
					query,
					summary,
					rowCount,
					data
				});
			},
			onAgentThought: (thought, conversationId) => {
				this.currentCallbacks?.onAgentThought?.({
					agent: thought.agent,
					kind: thought.kind,
					delta: thought.delta,
					tool_name: thought.tool_name,
					tool_args: thought.tool_args,
					plan: thought.plan
				});
			},
			// A withdrawn answer must not survive in the accumulator: the
			// fallback/repair that follows streams into a clean buffer, and the
			// drawer clears its placeholder (SDK ≥ 2026.12.4 sends this; the
			// optional call keeps older SDK installs working).
			onContentReset: (_conversationId) => {
				this.accumulatedContent = '';
				this.currentCallbacks?.onContentReset?.();
			},
			onConfirmationRequired: (request, _conversationId) => {
				this.currentCallbacks?.onConfirmationRequired?.({
					confirmation_id: request.confirmation_id,
					agent: request.agent,
					tool_name: request.tool_name,
					tool_args: request.tool_args,
					reason: request.reason
				});
			},
			onDone: (usage, conversationId, extras) => {
				const usageStats = usage
					? {
							promptTokens: usage.prompt_tokens,
							completionTokens: usage.completion_tokens,
							totalTokens: usage.total_tokens,
							cachedTokens: usage.cached_tokens
						}
					: undefined;
				const turnExtras: TurnExtras | undefined = extras
					? {
							dailyQuota: extras.daily_quota
								? {
										requests: extras.daily_quota.requests,
										tokens: extras.daily_quota.tokens,
										resetsAt: extras.daily_quota.resets_at
									}
								: undefined,
							matchedIntentRules: extras.matched_intent_rules?.map((r) => ({
								keyword: r.keyword,
								requiredTable: r.required_table,
								forbiddenTable: r.forbidden_table,
								requiredTool: r.required_tool,
								forbiddenTool: r.forbidden_tool
							})),
							// Optional-field discipline like dailyQuota above: absent
							// unless the server flagged it, so turn extras stay
							// comparable across SDK versions.
							...(extras.truncated === true ? { truncated: true } : {}),
							verify: extras.verify
								? {
										language_ok: extras.verify.language_ok,
										grounding_ok: extras.verify.grounding_ok,
										issues: extras.verify.issues,
										repaired: extras.verify.repaired
									}
								: undefined
						}
					: undefined;
				this.currentCallbacks?.onDone?.(usageStats, turnExtras);
			},
			// The last two parameters are optional so this also fits an SDK whose
			// onError has three arguments.
			onError: (error: string, code?: string, _conversationId?: string, detail?: string) => {
				this.currentCallbacks?.onError?.(error, code, detail);
			},
			reconnectAttempts: 3,
			reconnectDelay: 1000
		};

		this.chat = new FluxbaseAIChat(chatOptions);
		await this.chat.connect();
	}

	/**
	 * Disconnect from the chat WebSocket
	 */
	disconnect(): void {
		if (this.chat) {
			this.chat.disconnect();
			this.chat = null;
		}
		this.conversationId = null;
		this.currentCallbacks = null;
		this.accumulatedContent = '';
	}

	/**
	 * Check if connected to the chat
	 */
	isConnected(): boolean {
		return this.chat?.isConnected() ?? false;
	}

	/**
	 * Fetch the current user's daily quota snapshot for a chatbot (initial load).
	 * Live per-turn updates arrive via the `onDone` extras; use this to seed the UI
	 * before the first turn. `chatbotId` is the Fluxbase chatbot UUID (or resolvable
	 * identifier). Returns null on error or when no limits are configured.
	 */
	async getDailyUsage(chatbotId: string): Promise<DailyQuotaSnapshot | null> {
		try {
			const { data, error } = await fluxbase.ai.getUsage(chatbotId);
			if (error) {
				console.warn('[chat] getUsage failed:', error);
				return null;
			}
			if (!data) return null;
			return {
				requests: data.requests,
				tokens: data.tokens,
				resetsAt: data.resets_at
			};
		} catch (err) {
			console.warn('[chat] getUsage threw:', err);
			return null;
		}
	}

	/**
	 * Resolve a chatbot by name and return its daily quota snapshot. Convenience
	 * for initial UI load (live per-turn updates come via onDone extras).
	 */
	async getDailyUsageForName(name: string): Promise<DailyQuotaSnapshot | null> {
		try {
			const { data, error } = await fluxbase.ai.lookupChatbot(name);
			if (error || !data?.chatbot?.id) return null;
			return this.getDailyUsage(data.chatbot.id);
		} catch (err) {
			console.warn('[chat] lookupChatbot threw:', err);
			return null;
		}
	}

	/**
	 * Start a new chat session with a chatbot
	 */
	async startChat(
		chatbot: string = 'wayli-assistant',
		namespace: string = 'wayli',
		existingConversationId?: string
	): Promise<string> {
		if (!this.chat || !this.isConnected()) {
			throw new Error('Not connected. Call connect() first.');
		}

		this.conversationId = await this.chat.startChat(chatbot, namespace, existingConversationId);
		return this.conversationId;
	}

	/**
	 * Send a message in the current conversation
	 *
	 * @param pageContext Optional page-context string (e.g. 'plan', 'default').
	 *   The supervisor uses it to look up a PageProfile and bias specialist
	 *   routing. Ignored for non-supervisor chatbots.
	 */
	async sendMessage(
		content: string,
		callbacks?: ChatCallbacks,
		pageContext?: string
	): Promise<void> {
		if (!this.chat || !this.isConnected()) {
			throw new Error('Not connected. Call connect() first.');
		}

		if (!this.conversationId) {
			throw new Error('No active conversation. Call startChat() first.');
		}

		// Update callbacks if provided
		if (callbacks) {
			this.currentCallbacks = callbacks;
		}

		// Reset accumulated content for new message
		this.accumulatedContent = '';

		// Send the message (with optional pageContext for supervisor-mode chatbots)
		this.chat.sendMessage(this.conversationId, content, pageContext ? { pageContext } : undefined);
	}

	/**
	 * Cancel the current message generation
	 */
	cancel(): void {
		if (this.chat && this.conversationId) {
			this.chat.cancel(this.conversationId);
		}
	}

	/**
	 * Answer a confirmation_required event (Fluxbase 2026.12.4+): whether the
	 * user approves the write the action agent proposed. The server tells the
	 * model the action was not performed on decline or timeout.
	 */
	confirm(confirmationId: string, approved: boolean): void {
		if (!this.chat || !this.conversationId) {
			throw new Error('Not connected. Call connect() and startChat() first.');
		}
		this.chat.confirm(confirmationId, approved);
	}

	/**
	 * Get the accumulated response content
	 */
	getAccumulatedContent(): string {
		if (this.chat && this.conversationId) {
			return this.chat.getAccumulatedContent(this.conversationId);
		}
		return this.accumulatedContent;
	}

	/**
	 * Get the current conversation ID
	 */
	getConversationId(): string | null {
		return this.conversationId;
	}

	/**
	 * Generate a unique message ID
	 */
	generateMessageId(): string {
		return `msg_${Date.now()}_${++this.messageIdCounter}`;
	}

	/**
	 * List conversations for the current user
	 */
	async listConversations(options?: ListConversationsOptions): Promise<ListConversationsResult> {
		const { data, error } = await fluxbase.ai.listConversations(options);
		if (error) {
			throw error;
		}
		return data as unknown as ListConversationsResult;
	}

	/**
	 * Get a specific conversation with its messages
	 */
	async getConversation(conversationId: string): Promise<AIUserConversationDetail> {
		const { data, error } = await fluxbase.ai.getConversation(conversationId);
		if (error) {
			throw error;
		}
		return data as unknown as AIUserConversationDetail;
	}

	/**
	 * Delete a conversation
	 */
	async deleteConversation(conversationId: string): Promise<void> {
		const { error } = await fluxbase.ai.deleteConversation(conversationId);
		if (error) {
			throw error;
		}
	}

	/**
	 * Update a conversation's title
	 */
	async updateConversation(conversationId: string, title: string): Promise<void> {
		const { error } = await fluxbase.ai.updateConversation(conversationId, { title });
		if (error) {
			throw error;
		}
	}

	/**
	 * Build WebSocket URL from config
	 */
	private buildWsUrl(): string {
		const baseUrl = config.fluxbaseUrl;

		// Convert HTTP(S) to WS(S)
		const wsProtocol = baseUrl.startsWith('https') ? 'wss' : 'ws';
		const wsUrl = baseUrl.replace(/^https?:/, wsProtocol + ':');

		return `${wsUrl}/ai/ws`;
	}
}

// Export singleton instance
export const chatService = new ChatService();

// Also export the class for testing
export { ChatService };
