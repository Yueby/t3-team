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
const searchPackage = JSON.stringify({
  name: 'dsh-free-search', version: '1.7.0', bin: { 'dsh-free-search-mcp': 'bin/mcp.js' },
})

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
  // The fixture only uses the real package metadata check from the setup helper.
  put(join(src, 'T3_RULES.md'), heading + '\nmanaged\n')
  put(join(src, 'SKILL.md'), 'skill')
  put(join(src, 'README.md'), 'readme')
  put(join(src, 'SETUP_WITH_AI.md'), 'setup')
  put(join(src, 'setup-helper.mjs'), `
    import { hasFreeSearch } from './deepseek-acp-mcp-proxy.mjs'
    if (process.argv.includes('--check-free-search') && !hasFreeSearch()) process.exitCode = 1
  `)
  copyFileSync(resolve(import.meta.dirname, '..', 'deepseek-acp-mcp-proxy.mjs'), join(src, 'deepseek-acp-mcp-proxy.mjs'))
  put(join(src, 'deepseek-mcp-servers.json'), '[]')
  for (const name of ['designer', 'explorer', 'fixer', 'oracle']) put(join(src, 'roles', name + '.md'), 'v1')
  for (const script of ['install.sh', 'install.ps1']) {
    copyFileSync(resolve(import.meta.dirname, '..', script), join(src, script))
  }
  mkdirSync(dirname(hook), { recursive: true })

  function run({ from = src, mcp = false, fail, install = false, noPi = false, configure = false } = {}) {
    const env = {
      ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'local'),
      PI_CODING_AGENT_DIR: piDir, TEST_HOME: home, TEST_SRC: from, TEST_BIN: bin,
      TEST_NODE: process.execPath, TEST_NPM_LOG: npmLog,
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
        fi
        export HOME="$TEST_HOME"
        [ "$HOME" -ef "$PWD/home" ] || exit 99
        if [ -d "$TEST_BIN" ]; then
          export PATH="$TEST_BIN:/usr/bin:/bin"
        fi
        exec bash "$TEST_SRC/install.sh" ${install ? '' : '--skip-install'} ${noPi ? '--no-pi' : ''} ${configure ? '--configure-t3' : ''}
      `], { cwd: dir, env, encoding: 'utf8' })
    } else {
      result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `
        $ErrorActionPreference = 'Stop'
        Set-Variable -Name HOME -Scope Global -Force -Value $env:TEST_HOME
        if ($HOME -ne (Join-Path $PWD 'home')) { exit 99 }
        if (Test-Path -LiteralPath $env:TEST_BIN) { $env:Path = "$env:TEST_BIN;$env:SystemRoot\\System32" }
        & (Join-Path $env:TEST_SRC 'install.ps1') ${install ? '' : '-SkipInstall'} ${mcp ? '-LinkAntigravityMcp' : ''} ${noPi ? '-NoPi' : ''} ${configure ? '-ConfigureT3' : ''}
      `], { cwd: dir, env, encoding: 'utf8' })
    }
    if (result.error) throw result.error
    const output = result.stdout + result.stderr
    if (fail) {
      assert.notEqual(result.status, 0, output)
      assert.match(output, fail)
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
      f.run({ fail: /invalid t3-team markers/i })
      assert.equal(read(f.rules), rules)
    }
  })

  test(shell + ' syncs the base MCP config and rejects an incomplete source', { skip }, t => {
    const f = fixture(t, shell)
    const config = 'deepseek-mcp-servers.json'
    f.run()
    assert.equal(read(join(f.target, config)), read(join(f.src, config)))
    put(join(f.src, config), '[{"name":"example","disabled":true}]')
    f.run()
    const updated = read(join(f.src, config))
    assert.equal(read(join(f.target, config)), updated)
    unlinkSync(join(f.src, config))
    f.run({ fail: /Missing .*deepseek-mcp-servers\.json/ })
    assert.equal(read(join(f.target, config)), updated)
  })

  test(shell + ' rejects a missing source helper before sync or stale helper execution', { skip }, t => {
    const f = fixture(t, shell)
    const marker = join(f.home, 'stale-helper-ran')
    const stale = 'import { writeFileSync } from "node:fs"; writeFileSync(' + JSON.stringify(marker) + ', "executed")'
    put(join(f.target, 'setup-helper.mjs'), stale)
    unlinkSync(join(f.src, 'setup-helper.mjs'))
    f.run({ configure: true, fail: /Missing .*setup-helper\.mjs/ })
    assert.equal(existsSync(marker), false)
    assert.equal(existsSync(f.rules), false)
    assert.equal(read(join(f.target, 'setup-helper.mjs')), stale)
  })

  test(shell + ' installs DSH and pinned upstream search while preserving an existing Pi installation', { skip }, t => {
    const f = fixture(t, shell)
    const agents = ['codex', 'agy', 'deepseek-acp']
    if (shell === 'bash') {
      const stub = (name, body) => {
        const file = join(f.bin, name)
        put(file, '#!/bin/sh\n' + body + '\n')
        chmodSync(file, 0o755)
      }
      for (const agent of agents) stub(agent, 'exit 0')
      stub('node', 'exec "$TEST_NODE" "$@"')
      stub('npm', [
        'echo "$*" >> "$TEST_NPM_LOG"',
        'if [ "$*" = "install -g @deepseek-ai/dsh@latest" ]; then',
        '  cp -p "$TEST_BIN/codex" "$TEST_BIN/dsh"',
        '  exit',
        'fi',
        '[ "$1" = install ] && [ "$2" = --prefix ] || exit 98',
        'package="$3/node_modules/dsh-free-search"',
        'mkdir -p "$package/bin" "$package/lib"',
        'touch "$package/lib/mcp_engines.js" "$package/lib/mcp_server.js"',
        `printf '%s\\n' '${searchPackage}' > "$package/package.json"`,
        'printf "// fixture" > "$package/bin/mcp.js"',
      ].join('\n'))
    } else {
      for (const agent of agents) put(join(f.bin, agent + '.cmd'), '@exit /b 0\r\n')
      put(join(f.bin, 'node.cmd'), '@"%TEST_NODE%" %*\r\n')
      put(join(f.bin, 'npm.cmd'), [
        '@echo off',
        '>>"%TEST_NPM_LOG%" echo %*',
        'if "%~2"=="--prefix" goto search',
        'if not "%*"=="install -g @deepseek-ai/dsh@latest" exit /b 98',
        'copy /y "%TEST_BIN%\\codex.cmd" "%TEST_BIN%\\dsh.cmd" >nul',
        'exit /b',
        ':search',
        'if not "%~1"=="install" exit /b 98',
        'if not "%~2"=="--prefix" exit /b 98',
        'set "STUB_PACKAGE=%~3\\node_modules\\dsh-free-search"',
        'mkdir "%STUB_PACKAGE%\\bin"',
        'mkdir "%STUB_PACKAGE%\\lib"',
        '>"%STUB_PACKAGE%\\lib\\mcp_engines.js" echo // fixture',
        '>"%STUB_PACKAGE%\\lib\\mcp_server.js" echo // fixture',
        `>"%STUB_PACKAGE%\\package.json" echo ${searchPackage}`,
        '>"%STUB_PACKAGE%\\bin\\mcp.js" echo // fixture',
      ].join('\r\n') + '\r\n')
    }
    const piRules = join(f.piDir, 'AGENTS.md')
    const piModels = join(f.piDir, 'models.json')
    put(piRules, 'preserve me\n')
    put(piModels, '{"custom":42}\n')
    assert.match(f.run(), /dsh-free-search.*without (?:--skip-install|-SkipInstall)/)
    assert.equal(existsSync(f.npmLog), false)
    assert.equal(existsSync(join(f.target, '.runtime')), false)
    assert.match(f.run({ install: true }), /INST +DeepSeek Harness/)
    assert.equal(read(join(f.target, '.runtime', 'node_modules', 'dsh-free-search', 'package.json')).trim(), searchPackage)
    const installed = read(f.npmLog).trim().split(/\r?\n/)
    assert.equal(installed.length, 2)
    assert.equal(installed[0], 'install -g @deepseek-ai/dsh@latest')
    assert.match(installed[1], /^install --prefix .*[\\/]\.runtime"? --ignore-scripts --no-save --no-package-lock --legacy-peer-deps --no-audit --no-fund dsh-free-search@1\.7\.0$/)
    const hook = read(f.hook)
    const legacyFlag = shell === 'bash' ? '--no-pi' : '-NoPi'
    put(f.hook, hook.trimEnd() + ' ' + legacyFlag + '\n')
    assert.match(f.run({ install: true, noPi: true }), /OK +DeepSeek Harness/)
    assert.deepEqual(read(f.npmLog).trim().split(/\r?\n/), installed)
    assert.equal(read(f.hook), hook)
    assert.equal(read(piRules), 'preserve me\n')
    assert.equal(read(piModels), '{"custom":42}\n')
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
