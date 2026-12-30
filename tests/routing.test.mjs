import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Check static prompt contracts. These tests do not dispatch models or make search calls.
const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8')
const roleNames = ['explorer', 'fixer', 'designer', 'oracle']
const roles = Object.fromEntries(roleNames.map(role =>
  [role, readFileSync(new URL(`../roles/${role}.md`, import.meta.url), 'utf8')]))

function section(prompt, heading) {
  const lines = prompt.split(/\r?\n/)
  const start = lines.findIndex(line => /^#{2,3} /.test(line) &&
    line.replace(/^#{2,3} /, '').startsWith(heading))
  assert.notEqual(start, -1, heading)
  const end = lines.findIndex((line, index) => index > start && /^#{2,3} /.test(line))
  return lines.slice(start + 1, end === -1 ? lines.length : end).join('\n')
}

function rows(heading) {
  return section(skill, heading).split('\n')
    .filter(line => line.startsWith('| `@'))
    .map(line => line.split('|').slice(1, -1).map(cell => cell.replaceAll('`', '').trim()))
}

test('Standard targets match the matrix and Fixer escalates on the same driver', () => {
  const roster = rows('Roles and Delegation Targets')
  const tiers = rows('Difficulty per subtask')
  assert.deepEqual(roster.map(([role]) => role), roleNames.map(role => `@${role}`))
  assert.equal(tiers.length, 4)
  for (const [role, , provider, model, options, , promptPath] of roster) {
    const tier = tiers.find(([label]) => label.startsWith(`${role} (`))
    assert.ok(tier, role)
    const [label, simple, standard, complex, exceptional] = tier
    const [, key] = label.match(/, (\w+)\)$/)
    assert.equal(promptPath, `~/.agents/t3-team/roles/${role.slice(1)}.md`)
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
    if (role === '@designer') {
      assert.equal(provider, 'antigravity')
      assert.equal(model, 'gemini-4-neon')
      assert.equal(key, 'thought_level')
      assert.deepEqual([simple, standard, complex, exceptional], ['gemini-helium / low', 'high', 'xhigh', 'xhigh'])
    }
    const rank = [simple, standard, complex, exceptional].map(s =>
      ['low', 'medium', 'high', 'xhigh', 'max'].indexOf(s.split(' / ').at(-1)))
    assert.ok(rank.every((level, i) => level >= 0 && (!i || level >= rank[i - 1])), role)
  }
})

test('Explorer resolves exact DSH model IDs and avoids unrelated Flash models and ACP agents', () => {
  const targets = section(skill, 'Roles and Delegation Targets')
  const rotation = section(skill, 'Same-Driver Failover')
  const fallback = section(skill, 'Cross-Driver Fallback')
  assert.match(targets, /`::`[^.]*\bexact\w*\b[^.]*`kimi-k3\.2-flash`/i)
  assert.match(targets, /`kimi-api::kimi-k3\.2-flash`/)
  assert.ok(targets.includes('`target.model`'))
  assert.ok(rotation.includes('`acpRegistry`') && rotation.includes('DeepSeek Harness'))
  assert.match(fallback, /`<custom>::deepseek-flash`[\s\S]*`<custom>::deepseek-v[\d.]+-flash-\d+`/)
  assert.match(fallback, /`deepseek-official::deepseek-flash`/)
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

test('briefs preserve specialist routing, labels, and read-only boundaries', () => {
  const brief = section(skill, 'Delegation Brief')
  assert.ok(brief.includes('@<role>: '))
  assert.ok(brief.includes('READ-ONLY'))
  const targets = section(skill, 'Roles and Delegation Targets')
  assert.match(targets, /\bnative\b/i)
  assert.match(targets, /`orchestrator_capabilities`[^.]*before[^.]*`delegate_task`/)
  for (const role of ['explorer', 'oracle']) assert.match(roles[role], /\bREAD-ONLY\b/)
  for (const role of roleNames) assert.match(roles[role], /\b[Dd]o not\b[^.]*\bdelegate further\b/)
})

test('only Explorer uses the execution machine marker to discover keyed engines', () => {
  const marker = '`~/.agents/t3-team/.runtime/search-engines.json`'
  const engines = section(roles.explorer, 'Engine selection')
  for (const prompt of [skill, roles.fixer, roles.designer, roles.oracle]) {
    assert.ok(!prompt.includes(marker))
  }
  assert.ok(engines.includes(marker))
  assert.match(engines, /\b(?:missing|unreadable|invalid)\b[^.]*`engine: "auto"`/)
})

test('Explorer applies pins and exclusions before the default engine order', () => {
  const engines = section(roles.explorer, 'Engine selection')
  assert.match(engines, /\bpin\w*\b/i)
  assert.match(engines, /\bexclu\w*\b/i)
  const routes = [...engines.matchAll(/`(exa|tavily|engine: "auto")`/g)].map(match => match[1])
  assert.deepEqual(routes.slice(-3), ['exa', 'tavily', 'engine: "auto"'])
})

test('startup rotation requires a bounded per-dispatch wait and confirmed cancellation', () => {
  const steps = section(skill, 'Slow startup').trim().split(/^\d+\. /m).slice(1)
  const [eligibility, timeout, cancel, rotate] = steps
  for (const token of ['per dispatch', 'retries', 'untried compatible spare',
    'mode: "wait"', 'timeoutMs: 45000', 'mode: "async"', 'user-pinned', 'native']) {
    assert.ok(eligibility.includes(token), token)
  }
  assert.match(timeout, /\ball\b/i)
  assert.deepEqual(new Set([...timeout.matchAll(/`([^`]+: [^`]+)`/g)].map(match => match[1])),
    new Set(['waitTimedOut: true', 'status: "starting"', 'workState: "working"',
      'hasPendingQuestion: false', 'pendingApproval: null', 'hasPendingChildRuns: false']))
  assert.match(cancel, /`task_cancel`.*confirmed `cancelled`/)
  assert.match(cancel, /`cancel_requested`.*`next`/)
  assert.match(cancel, /`task_status` only on a completion wake/)
  assert.match(rotate, /After confirmation[^.]*Retry safety/)
})

test('parallel dispatch keeps startup waits, writer isolation, and independent reviews', () => {
  const workflow = section(skill, 'How to Work')
  assert.match(workflow, /"Slow startup"[^.]*batching/)
  assert.match(workflow, /async[^.]*first[^.]*startup waits[^.]*concurrently[^.]*sequentially/)
  assert.match(section(skill, 'Parallel Writes and Isolation'), /`isolation: "worktree"`/)
  assert.match(section(skill, 'Verification and Review'), /independent reviews in parallel/)
})
