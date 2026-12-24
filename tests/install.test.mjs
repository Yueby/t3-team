import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  lstatSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

const windows = process.platform === 'win32'
const bash = windows ? join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe') : 'bash'
const begin = '<!-- t3-team:begin -->'
const end = '<!-- t3-team:end -->'
const heading = '## Multi-agent orchestration (T3 Code only)'

function put(file, contents) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, contents)
}
const read = (file) => readFileSync(file, 'utf8')
const inode = (file) => statSync(file, { bigint: true }).ino

function fixture(t, shell) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 't3-team test-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home')
  const src = join(dir, 'source')
  const target = join(home, '.agents', 't3-team')
  const rules = join(home, '.codex', 'AGENTS.md')
  const link = join(home, '.codex', 'skills', 't3-team', 'SKILL.md')
  const hook = join(target, '.git', 'hooks', 'post-merge')
  const skill = join(target, 'SKILL.md')
  const role = join(target, 'roles', 'fixer.md')
  const script = shell === 'bash' ? 'install.sh' : 'install.ps1'
  // Minimal source fixture excludes setup-helper, so no real settings, npm or HTTP are used.
  put(join(src, 'T3_RULES.md'), heading + '\nmanaged\n')
  put(join(src, 'SKILL.md'), 'skill')
  put(join(src, 'roles', 'fixer.md'), 'v1')
  copyFileSync(resolve(import.meta.dirname, '..', script), join(src, script))
  mkdirSync(dirname(hook), { recursive: true })

  function run({ from = src, mcp = false, fail = false } = {}) {
    const env = { ...process.env, HOME: home, USERPROFILE: home, TEST_HOME: home, TEST_SRC: from }
    delete env.BASH_ENV
    let result
    if (shell === 'bash') {
      result = spawnSync(bash, ['--noprofile', '--norc', '-c', `
        set -eu
        if command -v cygpath >/dev/null; then
          TEST_HOME=$(cygpath -u "$TEST_HOME")
          TEST_SRC=$(cygpath -u "$TEST_SRC")
        fi
        export HOME="$TEST_HOME"
        [ "$HOME" -ef "$PWD/home" ] || exit 99
        exec bash "$TEST_SRC/install.sh" --skip-install
      `], { cwd: dir, env, encoding: 'utf8' })
    } else {
      result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `
        $ErrorActionPreference = 'Stop'
        Set-Variable -Name HOME -Scope Global -Force -Value $env:TEST_HOME
        if ($HOME -ne (Join-Path $PWD 'home')) { exit 99 }
        & (Join-Path $env:TEST_SRC 'install.ps1') -SkipInstall ${mcp ? '-LinkAntigravityMcp' : ''}
      `], { cwd: dir, env, encoding: 'utf8' })
    }
    if (result.error) throw result.error
    const output = result.stdout + result.stderr
    if (fail) {
      assert.notEqual(result.status, 0, output)
      assert.match(output, /invalid t3-team markers/i)
    } else {
      assert.equal(result.status, 0, output)
    }
    return output
  }
  return { home, src, target, rules, link, hook, skill, role, run }
}

for (const shell of ['bash', 'powershell']) {
  const skip = shell === 'powershell' ? !windows : windows && !existsSync(bash)
  test(shell + ' installs, upgrades in place, and preserves user content', { skip }, t => {
    const f = fixture(t, shell)
    const custom = join(f.target, 'roles', 'local.md')
    put(custom, 'local')
    put(f.rules, heading + '\nkeep me\n' + begin + '\nold\n' + end + '\nuser tail\n')
    put(f.hook, '#!/bin/sh\necho custom\n')
    f.run()
    assert.equal(read(f.role), 'v1')
    assert.equal(inode(f.link), inode(f.skill))
    assert.match(read(f.rules), /keep me\n<!-- t3-team:begin -->/)
    assert.match(read(f.rules), /managed\n<!-- t3-team:end -->\nuser tail/)
    const original = read(f.rules)
    // Same bytes, wrong hardlink group: the next install must repair it.
    const stale = join(f.home, 'stale.md')
    copyFileSync(f.skill, stale)
    unlinkSync(f.link)
    linkSync(stale, f.link)
    put(join(f.src, 'roles', 'fixer.md'), 'v2')
    f.run()
    assert.equal(read(f.role), 'v2')
    assert.equal(existsSync(join(f.target, 'roles', 'roles')), false)
    assert.equal(read(custom), 'local')
    assert.equal(read(f.rules), original)
    assert.equal(read(f.hook), '#!/bin/sh\necho custom\n')
    assert.equal(inode(f.link), inode(f.skill))
    assert.notEqual(inode(f.link), inode(stale))
  })

  test(shell + ' refuses malformed marker pairs without modifying the file', { skip }, t => {
    const f = fixture(t, shell)
    for (const markers of [[begin], [end], [end, begin], [begin, end, begin, end]]) {
      const rules = ['before', ...markers, 'after'].join('\r\n')
      put(f.rules, rules)
      f.run({ fail: true })
      assert.equal(read(f.rules), rules)
    }
  })
}

test('Bash recognizes directory aliases and upgrades the managed hook', { skip: windows }, t => {
  const f = fixture(t, 'bash')
  f.run()
  const alias = join(f.home, 'alias')
  symlinkSync(f.target, alias)
  unlinkSync(f.link)
  symlinkSync(f.skill, f.link)
  put(f.hook, '#!/usr/bin/env bash\n# Auto re-sync t3-team hardlinks after git pull\n"$HOME/.agents/t3-team/install.sh" --skip-install\n')
  assert.doesNotMatch(f.run({ from: alias }), /Installing package into/)
  assert.equal(read(f.skill), 'skill')
  assert.equal(lstatSync(f.link).isSymbolicLink(), false)
  assert.equal(inode(f.link), inode(f.skill))
  assert.match(read(f.hook), /\nbash "\$HOME\/.agents\/t3-team\/install.sh" --skip-install/)
})

test('PowerShell keeps the old Antigravity config and links the replacement only once', { skip: !windows }, t => {
  const f = fixture(t, 'powershell')
  const global = join(f.home, '.gemini', 'config', 'mcp_config.json')
  const instance = join(f.home, '.t3', 'userdata', 'providers', 'antigravity', 'demo', 'config', 'mcp_config.json')
  put(global, '{"global":true}')
  put(instance, '{"custom":true}')
  f.run({ mcp: true })
  f.run({ mcp: true })
  const backups = readdirSync(dirname(instance)).filter(name => name.startsWith('mcp_config.json.bak.'))
  assert.equal(backups.length, 1)
  assert.equal(read(join(dirname(instance), backups[0])), '{"custom":true}')
  assert.equal(inode(instance), inode(global))
})
