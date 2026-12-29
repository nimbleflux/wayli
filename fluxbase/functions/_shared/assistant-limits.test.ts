// The startup reconcile of the assistant's usage limits: the recorded
// choice wins over whatever an older definition last wrote.
// Run: deno test --no-lock fluxbase/functions/_shared/assistant-limits.test.ts

import assert from 'node:assert/strict'
const { test } = await import('node:test')

const { recordedLimit, reconcileLimits, UNLIMITED } = await import('./assistant-limits.ts')

test('a never-recorded choice means unlimited, the Wayli default', () => {
  assert.deepEqual(reconcileLimits({}, { requests: 200, tokens: 100000 }), UNLIMITED)
  assert.deepEqual(
    reconcileLimits({ requests: undefined, tokens: null }, { requests: 0, tokens: 0 }),
    null,
  )
})

test('the recorded choice is the target', () => {
  assert.deepEqual(
    reconcileLimits({ requests: 100, tokens: 200000 }, { requests: 200, tokens: 100000 }),
    { requests: 100, tokens: 200000 },
  )
  assert.deepEqual(
    reconcileLimits({ requests: 0, tokens: 0 }, { requests: 200, tokens: 100000 }),
    UNLIMITED,
  )
})

test('a stored { value } wrapper is unwrapped', () => {
  assert.deepEqual(
    reconcileLimits(
      { requests: { value: 25 }, tokens: { value: 50000 } },
      { requests: 0, tokens: 0 },
    ),
    { requests: 25, tokens: 50000 },
  )
})

test('unreadable recorded values are off, not errors', () => {
  assert.equal(recordedLimit('soon'), 0)
  assert.equal(recordedLimit(-5), 0)
  assert.equal(recordedLimit(99.9), 99)
  assert.equal(recordedLimit(200), 200)
})

test('an aligned record is a no-op', () => {
  assert.deepEqual(
    reconcileLimits({ requests: 200, tokens: 100000 }, { requests: 200, tokens: 100000 }),
    null,
  )
})
