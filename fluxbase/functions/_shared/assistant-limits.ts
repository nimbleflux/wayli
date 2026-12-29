/**
 * Reconciling the assistant's usage limits with the admin's recorded choice.
 *
 * The limits live on the chatbot record; the admin's choice lives in the
 * `wayli.ai.daily_*` app settings. Between rc.4 and rc.5 the definition
 * stopped declaring limits, and a Fluxbase >= 2026.12.8 sync keeps whatever
 * the record holds — so a record that an older definition wrote (200
 * requests / 100000 tokens a day) would sit there forever while the admin
 * sees "no limit" in Wayli. This makes the alignment automatic at startup:
 * whatever the last definition wrote is replaced by what the admin chose,
 * and a fresh install that never recorded a choice gets Wayli's default,
 * unlimited.
 */

/** The admin's recorded choice, as read from the app settings. Absent = never saved. */
export interface RecordedLimits {
  requests?: unknown
  tokens?: unknown
}

export interface UsageLimits {
  requests: number
  tokens: number
}

export const UNLIMITED: UsageLimits = { requests: 0, tokens: 0 }

/** One recorded side of the choice: a positive integer is a limit, everything else is off. */
export function recordedLimit(value: unknown): number {
  const limit = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0
}

/**
 * The limits the chatbot record should enforce, or null when it already
 * does. Unwraps the `{ value: … }` shape a stored setting may carry.
 */
export function reconcileLimits(
  recorded: RecordedLimits,
  current: UsageLimits,
): UsageLimits | null {
  const target: UsageLimits = {
    requests: recordedLimit(unwrap(recorded.requests)),
    tokens: recordedLimit(unwrap(recorded.tokens)),
  }
  if (target.requests === current.requests && target.tokens === current.tokens) return null
  return target
}

function unwrap(value: unknown): unknown {
  if (value && typeof value === 'object' && 'value' in (value as Record<string, unknown>)) {
    return (value as Record<string, unknown>).value
  }
  return value
}
