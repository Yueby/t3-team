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
