import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Check the routing contract in the actual prompt. No model calls or account failures.
const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8')
const explorer = readFileSync(new URL('../roles/explorer.md', import.meta.url), 'utf8')
function rows(heading) {
  const start = skill.indexOf(heading)
  assert.notEqual(start, -1, heading)
  return skill.slice(start).split(/^##+ /m)[0].split(/\r?\n/)
    .filter(line => line.startsWith('| `@'))
    .map(line => line.split('|').slice(1, -1).map(cell => cell.replaceAll('`', '').trim()))
}

test('Standard targets match the matrix and Fixer escalates on the same driver', () => {
  const roster = rows('Roles and Delegation Targets')
  const tiers = rows('Difficulty per subtask')
  assert.equal(tiers.length, 4)
  for (const [label, simple, standard, complex, exceptional] of tiers) {
    const [, role, key] = label.match(/^(@\w+) \(.+, (\w+)\)$/)
    const [, , provider, model, options] = roster.find(row => row[0] === role)
    assert.equal(JSON.parse(options)[key], standard)
    assert.ok(label.includes(model))
    if (role === '@explorer') {
      assert.equal(provider, 'acpRegistry_deepseek_harness')
      assert.equal(model, '<provider>::kimi-k3.2-flash')
      assert.deepEqual(JSON.parse(options), { reasoning: 'low', sandbox: 'read-only' })
      assert.deepEqual([simple, standard, complex, exceptional], ['low', 'low', 'high', 'max'])
    }
    if (role === '@fixer') {
      assert.equal(provider, 'codex')
      assert.equal(exceptional, 'gpt-6.3-astra / high')
    }
    const rank = [simple, standard, complex, exceptional].map(s =>
      ['low', 'medium', 'high', 'xhigh', 'max'].indexOf(s.split(' / ').at(-1)))
    assert.ok(rank.every((level, i) => level >= 0 && (!i || level >= rank[i - 1])), role)
  }
})

test('Explorer resolves exact DSH model IDs and avoids unrelated Flash models and ACP agents', () => {
  assert.match(skill, /after `::` exactly to `kimi-k3\.2-flash`/)
  assert.match(skill, /prefer `kimi-api::kimi-k3\.2-flash`.*sole exact match.*Ask on ties/)
  assert.match(skill, /truncated list cannot prove uniqueness or absence/)
  assert.match(skill, /full ID verbatim as `target.model`.*DSH instance as `providerInstanceId`/)
  assert.match(skill, /prefer `<custom>::deepseek-flash`.*deepseek-v4\.1-flash-1214.*Ask on ties/)
  assert.match(skill, /Never infer a DeepSeek route from a generic/)
  assert.match(skill, /Never rotate into unrelated ACP agents/)
  assert.doesNotMatch(skill, /\bpi\b|gemini-api\/|"thinking"/i)
})

test('DSH fallbacks enforce the correct sandbox and effort per role', () => {
  const fallback = rows('Cross-Driver Fallback (user-authorized')
  assert.deepEqual(fallback.map(([role, provider, model, options]) =>
    [role, provider, model, JSON.parse(options)]), [
    ['@explorer', 'acpRegistry_deepseek_harness', 'deepseek-flash', { reasoning: 'low', sandbox: 'read-only' }],
    ['@fixer', 'acpRegistry_deepseek_harness', 'google::gemini-helium', { reasoning: 'high', sandbox: 'workspace-write' }],
    ['@designer', 'acpRegistry_deepseek_harness', 'google::gemini-4-neon', { reasoning: 'high', sandbox: 'workspace-write' }],
    ['@oracle', 'acpRegistry_deepseek_harness', 'google::gemini-4-carbon', { reasoning: 'high', sandbox: 'read-only' }],
  ])
})

test('Explorer distinguishes search service failures from model failures and stays read-only', () => {
  assert.match(skill, /Always pass `sandbox: "read-only"`/)
  assert.match(skill, /Missing tools do not exhaust an account/)
  assert.match(skill, /never bypass an access denial or switch models solely for a search service error/i)
  assert.match(skill, /without duplicating its searches or redispatching for a search failure/)
  for (const name of ['context7', 'deepwiki', 'gh_grep', 'web_search', 'web_fetch']) {
    assert.ok(explorer.includes('`' + name + '`'), name)
  }
  assert.match(explorer, /READ-ONLY/)
  assert.match(explorer, /missing tool and outstanding lookup/)
})

test('Public search dispatch only passes engine names from the target machine', () => {
  const marker = '`~/.agents/t3-team/.runtime/search-engines.json`'
  assert.ok(skill.includes(`on the same machine, check ${marker} once per task`))
  assert.ok(explorer.includes(`On a remote machine, check its own ${marker} once`))
  for (const prompt of [skill, explorer]) {
    assert.match(prompt, /JSON array of `exa` and\/or `tavily` names/)
    assert.match(prompt, /missing, unreadable, malformed or empty/)
    assert.match(prompt, /never inspect credentials or raw configuration/i)
  }
  assert.match(skill, /Pass only those engine names as public search context, including an empty list/)
  assert.match(skill, /For remote Explorer, omit local engine flags/)
})

test('Explorer uses configured search engines in order and falls back to explicit auto', () => {
  assert.match(explorer, /Honor the user's explicit engine choice and disabled services/)
  assert.match(explorer, /configured `exa`, then configured `tavily`, then explicit `engine: "auto"` \(Bing then DuckDuckGo\)/)
  assert.match(explorer, /Skip unlisted keyed engines. With no confirmed keyed engines, use only `auto`/)
  assert.match(explorer, /Run the engines sequentially for the same lookup/)
  assert.match(explorer, /On rate limits, quota, auth errors, unusable or empty results, or transient search errors, advance once to the next allowed engine/)
  assert.match(explorer, /Skip blocked backends for the rest of the task and never bypass an access denial/)
  assert.match(explorer, /If the allowed engines are exhausted, report the remaining gaps/)
})

test('startup wait eligibility is decided per dispatch, including parallel work and retries', () => {
  const startup = skill.slice(skill.indexOf('**Slow startup'), skill.indexOf('**What counts as an account failure**'))
  assert.match(startup, /Choose the mode for each `delegate_task` dispatch before batching/)
  assert.match(startup, /every role, including parallel work, background tasks, retries, and rotations/)
  assert.match(startup, /untried same-driver account supports the selected model and options/)
  assert.match(startup, /`mode: "wait"` with `timeoutMs: 45000`/)
  assert.match(startup, /user-pinned instances, explicit async requests, and host requirements/)
  assert.match(startup, /without a compatible spare, default to `mode: "async"`/)
  assert.match(startup, /Required async and native dispatches have no startup check/)
})

test('rotation requires an unblocked startup timeout and confirmed cancellation', () => {
  const startup = skill.slice(skill.indexOf('**Slow startup'), skill.indexOf('**What counts as an account failure**'))
  for (const flag of ['waitTimedOut: true', 'status: "starting"', 'workState: "working"',
    'hasPendingQuestion: false', 'pendingApproval: null', 'hasPendingChildRuns: false']) {
    assert.ok(startup.includes(flag), flag)
  }
  assert.match(startup, /Only a confirmed `cancelled` result/)
  assert.match(startup, /Without confirmation, do not redispatch or poll/)
  assert.match(startup, /Never retry a user cancellation/)
})

test('batching gives required async jobs priority and preserves eligible startup waits', () => {
  const workflow = skill.slice(skill.indexOf('## How to Work'), skill.indexOf('## Delegation Brief'))
  assert.match(workflow, /Choose each dispatch mode under "Slow startup" before batching/)
  assert.match(workflow, /require async first, then issue independent eligible initial waits concurrently if the host supports concurrent calls/)
  assert.match(workflow, /Otherwise, issue bounded initial waits sequentially/)
  assert.match(workflow, /After each result, apply "Slow startup" as eligible, follow `next`, and resume remaining ready work/)
  assert.doesNotMatch(workflow, /parallel delegations \(`mode: "async"`/)
})
