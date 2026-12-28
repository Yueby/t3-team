import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  lstatSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

const windows = process.platform === 'win32'
const gitExecPath = windows && spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim()
const bash = !windows ? 'bash' : [
  join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
  gitExecPath && resolve(gitExecPath, '..', '..', '..', 'bin', 'bash.exe'),
].find(path => path && existsSync(path))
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
  const piDir = join(home, 'custom pi')
  const bin = join(dir, 'bin')
  const npmLog = join(dir, 'npm.log')
  const script = shell === 'bash' ? 'install.sh' : 'install.ps1'
  // Minimal source fixture excludes setup-helper, so no real settings or HTTP are used.
  put(join(src, 'T3_RULES.md'), heading + '\nmanaged\n')
  put(join(src, 'SKILL.md'), 'skill')
  put(join(src, 'roles', 'fixer.md'), 'v1')
  copyFileSync(resolve(import.meta.dirname, '..', script), join(src, script))
  mkdirSync(dirname(hook), { recursive: true })

  function run({ from = src, mcp = false, fail = false, install = false, noPi = false } = {}) {
    const env = {
      ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'local'),
      PI_CODING_AGENT_DIR: piDir, TEST_HOME: home, TEST_SRC: from, TEST_BIN: bin,
      TEST_NODE: process.execPath, TEST_NPM_LOG: npmLog, TEST_INSTALL: install ? '1' : '0',
    }
    delete env.BASH_ENV
    let result
    if (shell === 'bash') {
      result = spawnSync(bash, ['--noprofile', '--norc', '-c', `
        set -eu
        if command -v cygpath >/dev/null; then
          TEST_HOME=$(cygpath -u "$TEST_HOME")
          TEST_SRC=$(cygpath -u "$TEST_SRC")
          TEST_BIN=$(cygpath -u "$TEST_BIN")
          TEST_NODE=$(cygpath -u "$TEST_NODE")
          TEST_NPM_LOG=$(cygpath -u "$TEST_NPM_LOG")
          PI_CODING_AGENT_DIR=$(cygpath -u "$PI_CODING_AGENT_DIR")
        fi
        export HOME="$TEST_HOME"
        [ "$HOME" -ef "$PWD/home" ] || exit 99
        if [ "$TEST_INSTALL" = 1 ]; then
          export PATH="$TEST_BIN:/usr/bin:/bin"
          exec bash "$TEST_SRC/install.sh" ${noPi ? '--no-pi' : ''}
        fi
        exec bash "$TEST_SRC/install.sh" --skip-install ${noPi ? '--no-pi' : ''}
      `], { cwd: dir, env, encoding: 'utf8' })
    } else {
      result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `
        $ErrorActionPreference = 'Stop'
        Set-Variable -Name HOME -Scope Global -Force -Value $env:TEST_HOME
        if ($HOME -ne (Join-Path $PWD 'home')) { exit 99 }
        if ($env:TEST_INSTALL -eq '1') { $env:Path = "$env:TEST_BIN;$env:SystemRoot\\System32" }
        & (Join-Path $env:TEST_SRC 'install.ps1') ${install ? '' : '-SkipInstall'} ${mcp ? '-LinkAntigravityMcp' : ''} ${noPi ? '-NoPi' : ''}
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
  return { home, src, target, rules, link, hook, skill, role, piDir, bin, npmLog, run }
}

for (const shell of ['bash', 'powershell']) {
  const skip = shell === 'powershell' ? !windows : !bash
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

  test(shell + ' installs Pi once with npm and syncs rules to PI_CODING_AGENT_DIR', { skip }, t => {
    const f = fixture(t, shell)
    const agents = ['codex', 'agy', 'dsh', 'deepseek-acp']
    if (shell === 'bash') {
      const stub = (name, body) => {
        const file = join(f.bin, name)
        put(file, '#!/bin/sh\n' + body + '\n')
        chmodSync(file, 0o755)
      }
      for (const agent of agents) stub(agent, 'exit 0')
      stub('node', 'exec "$TEST_NODE" "$@"')
      stub('npm', [
        '[ "$*" = "install -g @earendil-works/pi-coding-agent" ] || exit 98',
        'echo "$*" >> "$TEST_NPM_LOG"',
        'cp -p "$TEST_BIN/codex" "$TEST_BIN/pi"',
      ].join('\n'))
    } else {
      for (const agent of agents) put(join(f.bin, agent + '.cmd'), '@exit /b 0\r\n')
      put(join(f.bin, 'node.cmd'), '@"%TEST_NODE%" %*\r\n')
      put(join(f.bin, 'npm.cmd'), [
        '@echo off',
        'if not "%*"=="install -g @earendil-works/pi-coding-agent" exit /b 98',
        '>>"%TEST_NPM_LOG%" echo %*',
        'copy /y "%TEST_BIN%\\codex.cmd" "%TEST_BIN%\\pi.cmd" >nul',
      ].join('\r\n') + '\r\n')
    }
    const piRules = join(f.piDir, 'AGENTS.md')
    put(piRules, 'preserve me\n')
    f.run({ install: true, noPi: true })
    assert.equal(existsSync(f.npmLog), false)
    assert.equal(read(piRules), 'preserve me\n')
    assert.match(read(f.hook), /(?:--no-pi|-NoPi)\n$/)
    assert.match(f.run({ install: true }), /INST +Pi \(@earendil-works\/pi-coding-agent\)/)
    assert.doesNotMatch(read(f.hook), /--no-pi|-NoPi/)
    assert.match(f.run({ install: true }), /OK +Pi \(@earendil-works\/pi-coding-agent\)/)
    assert.equal(read(f.npmLog).trim(), 'install -g @earendil-works/pi-coding-agent')
    assert.match(read(join(f.piDir, 'AGENTS.md')), /managed/)
    put(piRules, 'existing separate Pi install\n')
    f.run({ noPi: true })
    assert.equal(read(piRules), 'existing separate Pi install\n')
    assert.match(read(f.hook), /(?:--no-pi|-NoPi)\n$/)
    assert.equal(existsSync(join(f.home, '.pi')), false)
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
