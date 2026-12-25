/**
 * Live schema-compliance eval for the assistant's plan-writing contract.
 *
 * "Will the model actually emit the apply-trip-plan-changes schema?" — the
 * routing corpus measures routes; this measures the tool-call payload. It
 * replays the plan page's real instructions (main prompt + plan suffix,
 * extracted from fluxbase/chatbots/wayli-assistant.ts so it can never drift)
 * against an OpenAI-compatible provider with an `invoke_rpc` tool, then
 * validates the model's call against the RPC's strict all-or-nothing schema:
 * snake_case keys (day_number/start_time/cost_estimate — never day/time/cost),
 * op enum, title required on add, item_id required on update/delete.
 *
 * Run (needs a provider key; nothing is written anywhere):
 *
 *   OPENAI_API_KEY=sk-… FLUXBASE_EVAL_MODEL=gpt-4o-mini \
 *     bun fluxbase-chatbot-eval/plan-schema-eval.ts
 *
 * FLUXBASE_EVAL_BASE_URL points the request at any OpenAI-compatible endpoint
 * (default https://api.openai.com/v1). Exit code is non-zero on any failure,
 * so it can gate prompts in CI once a key lives in the runner.
 */
import { readFileSync } from 'node:fs';

const file = readFileSync(
  new URL('../fluxbase/chatbots/wayli-assistant.ts', import.meta.url),
  'utf8'
);

// ── Extract the real prompts from the chatbot source ────────────────────────

// The main prompt is the module's default export template literal; import it.
const { default: mainPrompt } = await import(
  new URL('../fluxbase/chatbots/wayli-assistant.ts', import.meta.url).href
);

// The plan suffix lives in the @fluxbase:page-contexts annotation comment.
// The block comment closes with a literal ` * ]` line — `\s` cannot match the
// star, so anchor on it exactly.
const annotation = file.match(/@fluxbase:page-contexts\s+\[([\s\S]*?)\n \* \]/);
if (!annotation) throw new Error('could not locate @fluxbase:page-contexts in the chatbot source');
// Strip the leading ` * ` comment decoration from each line, then parse.
const jsonText =
  '[' +
  annotation[1]
    .split('\n')
    .map((l) => l.replace(/^\s*\*\s?/, ''))
    .join('\n') +
  ']';
const profiles = JSON.parse(jsonText);
const planSuffix = profiles.find((p: { page: string }) => p.page === 'plan')?.suffix;
if (!planSuffix) throw new Error('no plan page profile in @fluxbase:page-contexts');

// ── Fixture: a plan page first message, exactly as the drawer composes it ────

const CURRENT_PLAN = [
  '[CURRENT PLAN]',
  '#11111111-1111-1111-1111-111111111111 d1 Flight home (transport)',
  '#22222222-2222-2222-2222-222222222222 d2 Old museum (sightseeing) 10:00'
].join('\n');

const TRIP_CONTEXT = [
  '[TRIP CONTEXT] trip_id=33333333-3333-3333-3333-333333333333; trip_title=Paris food weekend; start=2027-05-21; end=2027-05-23; num_days=3; primary_city=Paris; home_city=Berlin; user_language=en'
];

const cases: Array<{
  name: string;
  user: string;
  expect: { adds: number; updates?: number; deletes?: number };
}> = [
  {
    name: 'single add with time, type and cost',
    user: `${TRIP_CONTEXT}\n\n${CURRENT_PLAN}\n\nAdd a bistro dinner for day 1 at 20:00, budget 40 euros.`,
    expect: { adds: 1 }
  },
  {
    name: 'mixed add + update with real item_id',
    user: `${TRIP_CONTEXT}\n\n${CURRENT_PLAN}\n\nAdd a bakery breakfast on day 3 at 09:00, and move the Old museum on day 2 to 11:00.`,
    expect: { adds: 1, updates: 1 }
  },
  {
    name: 'food-focused day filling with descriptions',
    user: `${TRIP_CONTEXT}\n\n${CURRENT_PLAN}\n\nFill day 2 with food stops (lunch and dinner) with short descriptions and prices.`,
    expect: { adds: 2 }
  }
];

// ── Validate a call payload against the RPC's contract ──────────────────────

const RPC_FIELDS = new Set([
  'op',
  'day_number',
  'title',
  'type',
  'start_time',
  'end_time',
  'address',
  'description',
  'lat',
  'lng',
  'end_address',
  'sort_order',
  'item_id',
  'cost_estimate',
  'currency'
]);
const OP_ENUM = new Set(['add', 'update', 'delete']);

type Failure = string;

function validateChanges(raw: unknown): { changes?: any[]; failures: Failure[] } {
  const failures: Failure[] = [];
  if (typeof raw !== 'string') {
    return { failures: [`changes is not a string (got ${typeof raw})`] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { failures: [`changes is not valid JSON: ${(e as Error).message}`] };
  }
  if (!Array.isArray(parsed)) return { failures: ['changes is not a JSON array'] };

  parsed.forEach((item, i) => {
    const obj = item as Record<string, unknown>;
    const unknown = Object.keys(obj).filter((k) => !RPC_FIELDS.has(k));
    if (unknown.length)
      failures.push(`change ${i}: unknown field(s) ${unknown.join(', ')} — camelCase drift?`);
    if (!OP_ENUM.has(obj.op as string))
      failures.push(`change ${i}: bad op ${JSON.stringify(obj.op)}`);
    if (obj.op === 'add') {
      if (!obj.title) failures.push(`change ${i}: add without title`);
      const day = obj.day_number;
      if (!Number.isInteger(day) || (day as number) < 1)
        failures.push(
          `change ${i}: day_number must be an integer >= 1 (got ${JSON.stringify(day)})`
        );
    }
    if ((obj.op === 'update' || obj.op === 'delete') && !obj.item_id) {
      failures.push(`change ${i}: ${obj.op} without item_id`);
    }
  });
  return { changes: parsed, failures };
}

// ── Provider call ────────────────────────────────────────────────────────────

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) {
  console.error('OPENAI_API_KEY is required (FLUXBASE_EVAL_BASE_URL/FLUXBASE_EVAL_MODEL optional)');
  process.exit(2);
}
const baseUrl = process.env.FLUXBASE_EVAL_BASE_URL ?? 'https://api.openai.com/v1';
const model = process.env.FLUXBASE_EVAL_MODEL ?? 'gpt-4o-mini';

const INVOKE_RPC_TOOL = {
  type: 'function',
  function: {
    name: 'invoke_rpc',
    description:
      'Invoke a registered procedure. Use for plan changes via the apply-trip-plan-changes procedure.',
    parameters: {
      type: 'object',
      properties: {
        // The server's InvokeRPCTool input schema, verbatim in shape
        // (internal/mcp/tools/invoke.go): { name, namespace?, params }.
        name: { type: 'string', description: 'The name of the RPC procedure to invoke' },
        namespace: { type: 'string', description: 'Optional namespace for the procedure' },
        params: {
          type: 'object',
          description:
            'Parameters to pass to the procedure. For apply-trip-plan-changes: { trip_id, changes } — changes is a JSON ARRAY (as a string) of operations.'
        }
      },
      required: ['name']
    }
  }
};

let exitCode = 0;
for (const c of cases) {
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: `${mainPrompt}\n\n${planSuffix}` },
        { role: 'user', content: c.user }
      ],
      tools: [INVOKE_RPC_TOOL],
      tool_choice: 'auto',
      temperature: 0
    })
  });
  if (!res.ok) {
    console.error(`✗ ${c.name}: provider HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    exitCode = 1;
    continue;
  }
  const body = await res.json();
  const call = body.choices?.[0]?.message?.tool_calls?.find(
    (tc: any) => tc.function?.name === 'invoke_rpc'
  );
  if (!call) {
    console.error(
      `✗ ${c.name}: model made no invoke_rpc call (finish=${body.choices?.[0]?.finish_reason})`
    );
    exitCode = 1;
    continue;
  }
  let args: any;
  try {
    args = JSON.parse(call.function.arguments);
  } catch {
    console.error(`✗ ${c.name}: tool arguments are not valid JSON`);
    exitCode = 1;
    continue;
  }
  const problems: string[] = [];
  if (args.name !== 'apply-trip-plan-changes') problems.push(`name=${args.name}`);
  const { changes, failures } = validateChanges(args.params?.changes);
  problems.push(...failures);
  if (changes) {
    const adds = changes.filter((x) => x.op === 'add').length;
    const updates = changes.filter((x) => x.op === 'update').length;
    if (adds !== c.expect.adds) problems.push(`expected ${c.expect.adds} adds, got ${adds}`);
    if (c.expect.updates != null && updates !== c.expect.updates)
      problems.push(`expected ${c.expect.updates} updates, got ${updates}`);
  }
  if (problems.length) {
    console.error(
      `✗ ${c.name}\n    ${problems.join('\n    ')}\n    raw: ${String(args.params?.changes).slice(0, 400)}`
    );
    exitCode = 1;
  } else {
    console.log(`✓ ${c.name} — ${changes!.length} valid change(s)`);
  }
}

process.exit(exitCode);
