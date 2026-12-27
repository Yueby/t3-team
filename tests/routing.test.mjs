import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Check the routing contract in the actual prompt. No model calls or account failures.
const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8')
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
    if (role === '@explorer') assert.equal(JSON.parse(options).sandbox, 'read-only')
    else assert.ok(label.includes(model))
    if (role === '@fixer') {
      assert.equal(provider, 'codex')
      assert.equal(exceptional, 'gpt-6.3-astra / high')
    }
    const rank = [simple, standard, complex, exceptional].map(s =>
      ['low', 'medium', 'high', 'xhigh', 'max'].indexOf(s.split(' / ').at(-1)))
    assert.ok(rank.every((level, i) => level >= 0 && (!i || level >= rank[i - 1])), role)
  }
})

test('Pi fallback is restricted to the three approved Gemini routes at high', () => {
  const fallback = rows('Cross-Driver Fallback (user-authorized')
  assert.deepEqual(fallback.map(([role, provider, model, options]) =>
    [role, provider, model, JSON.parse(options)]), [
    ['@fixer', 'pi', 'gemini-api/gemini-helium', { thinking: 'high' }],
    ['@designer', 'pi', 'gemini-api/gemini-4-neon', { thinking: 'high' }],
    ['@oracle', 'pi', 'gemini-api/gemini-4-carbon', { thinking: 'high' }],
  ])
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
