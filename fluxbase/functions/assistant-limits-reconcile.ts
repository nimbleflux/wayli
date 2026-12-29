/**
 * Puts the wayli-assistant's usage limits back on the admin's recorded
 * choice, at startup.
 *
 * The limits are enforced on the chatbot record; the admin's choice lives in
 * the `wayli.ai.daily_*` app settings. Definitions stopped declaring limits
 * in Wayli rc.5, and a Fluxbase >= 2026.12.8 sync keeps whatever the record
 * holds — so a value an older definition wrote (200 requests / 100000 tokens
 * a day) would outlive its author forever, and the assistant would enforce
 * limits the admin turned off. The settings page reconciles on load; this
 * function makes startup do it, so nobody has to visit that page first.
 *
 * Invoked by web/startup.sh (and the chart's sync init container) right
 * after the chatbot sync, with the service key; never recorded intent is
 * Wayli's default, unlimited. Idempotent: an aligned record is a no-op.
 *
 * @fluxbase:require-role authenticated
 * @fluxbase:timeout 30
 * @fluxbase:allow-env true
 */

import { reconcileLimits, type RecordedLimits } from './_shared/assistant-limits.ts'
import type { FluxbaseClient } from '../jobs/types'

const REQUESTS_KEY = 'wayli.ai.daily_request_limit'
const TOKENS_KEY = 'wayli.ai.daily_token_budget'
const CHATBOT_NAME = 'wayli-assistant'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** One setting out of a prefix fetch, unwrapping stored `{ value }` shapes. */
function readKey(custom: Record<string, unknown>, key: string): unknown {
  const entry = custom[key]
  if (entry && typeof entry === 'object' && 'value' in (entry as Record<string, unknown>)) {
    return (entry as Record<string, unknown>).value
  }
  return entry
}

async function handler(
  _req: Request,
  _fluxbase: FluxbaseClient,
  fluxbaseService: FluxbaseClient | null,
): Promise<Response> {
  if (!fluxbaseService) {
    return json({ error: 'No tenant context — the assistant limits are not reachable' }, 503)
  }
  if (_req.method !== 'POST') return json({ error: 'POST required' }, 405)

  let custom: Record<string, unknown> = {}
  try {
    const { data, error } = await fluxbaseService.admin.settings.app.getSettings([], {
      prefix: 'wayli.ai.daily_',
    })
    if (error) return json({ error: String((error as Error).message || error) }, 500)
    custom = (data as Record<string, unknown>) ?? {}
  } catch (err) {
    return json({ error: (err as Error)?.message || 'Failed to read the recorded limits' }, 500)
  }
  const recorded: RecordedLimits = {
    requests: readKey(custom, REQUESTS_KEY),
    tokens: readKey(custom, TOKENS_KEY),
  }

  const { data: chatbots, error: listError } = await fluxbaseService.admin.ai.listChatbots('wayli')
  if (listError) {
    return json({ error: String((listError as Error).message || listError) }, 500)
  }
  const chatbot = (chatbots ?? []).find((c: { name: string }) => c.name === CHATBOT_NAME) as
    | { id: string; daily_request_limit?: number | null; daily_token_budget?: number | null }
    | undefined
  if (!chatbot) {
    return json({ error: `${CHATBOT_NAME} not found in the wayli namespace` }, 404)
  }

  const target = reconcileLimits(recorded, {
    requests: chatbot.daily_request_limit ?? 0,
    tokens: chatbot.daily_token_budget ?? 0,
  })
  if (!target) {
    return json({
      updated: false,
      limits: {
        requests: chatbot.daily_request_limit ?? 0,
        tokens: chatbot.daily_token_budget ?? 0,
      },
    })
  }

  const { error: updateError } = await fluxbaseService.admin.ai.updateChatbot(chatbot.id, {
    daily_request_limit: target.requests,
    daily_token_budget: target.tokens,
  })
  if (updateError) {
    return json({ error: String((updateError as Error).message || updateError) }, 500)
  }
  return json({ updated: true, limits: target })
}

export default handler
