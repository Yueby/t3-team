import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const root = join(import.meta.dirname, '..')
const http = (name, path = name) => ({ type: 'http', name, url: `https://mcp.example.invalid/${path}`, headers: [] })
const session = (mcpServers, method = 'session/new') => ({
  jsonrpc: '2.0', id: 1, method, params: { cwd: 'example', mcpServers },
})

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 't3-acp-proxy-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const proxy = join(home, 'deepseek-acp-mcp-proxy.mjs')
  const base = join(home, 'deepseek-mcp-servers.json')
  const local = join(home, 'deepseek-mcp-servers.local.json')
  const search = join(home, '.runtime', 'node_modules', 'dsh-free-search')
  const entry = join(search, 'bin', 'mcp.js')
  const acp = join(home, 'fake-acp.mjs')
  copyFileSync(join(root, 'deepseek-acp-mcp-proxy.mjs'), proxy)
  writeFileSync(base, '[]')
  mkdirSync(join(search, 'bin'), { recursive: true })
  mkdirSync(join(search, 'lib'))
  for (const file of ['mcp_engines.js', 'mcp_server.js']) writeFileSync(join(search, 'lib', file), '// fixture')
  writeFileSync(join(search, 'package.json'), JSON.stringify({
    name: 'dsh-free-search', version: '1.7.0', bin: { 'dsh-free-search-mcp': 'bin/mcp.js' },
  }))
  writeFileSync(entry, 'throw Error("Do not execute this fixture")')
  writeFileSync(acp, `
    import { createInterface } from 'node:readline'
    const lines = []
    for await (const line of createInterface({ input: process.stdin })) lines.push(line)
    console.log(JSON.stringify({ plugins: process.env.DEEPSEEK_ACP_PLUGINS,
      modelKey: process.env.DEEPSEEK_API_KEY, lines, args: process.argv.slice(2) }))
  `)

  function run({ env, lines = [session([])] } = {}) {
    const child = spawnSync(process.execPath, [proxy, '--fixture-option'], {
      cwd: home,
      env: { SystemRoot: process.env.SystemRoot, DEEPSEEK_ACP_BIN: acp, ...env },
      input: lines.map(line => typeof line === 'string' ? line : JSON.stringify(line)).join('\r\n'),
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stderr)
    return { ...JSON.parse(child.stdout), stderr: child.stderr }
  }
  return { run, base, local, search, entry }
}

test('attach sandboxed upstream search only on a session request and preserve ACP environment', t => {
  const { run, search, entry } = fixture(t)
  const request = ' ' + JSON.stringify(session([http('free_search')]))
  const plugins = ' [ { "name": "third-party" } ] '
  const modelKey = 'MODEL_KEY_FIXTURE'
  const result = run({
    env: { DEEPSEEK_ACP_PLUGINS: plugins, DEEPSEEK_API_KEY: modelKey, EXA_API_KEY: 'EXA_KEY_FIXTURE' },
    lines: [request, session([]), 'non-protocol input'],
  })
  assert.equal(result.lines[0], request)
  assert.equal(result.lines[2], 'non-protocol input')
  const args = ['--permission', `--allow-fs-read=${search}`]
  if (process.allowedNodeEnvironmentFlags.has('--allow-net')) args.push('--allow-net')
  assert.deepEqual(JSON.parse(result.lines[1]), session([{
    name: 'free_search', command: process.execPath, args: [...args, entry], env: [
      { name: 'DEEPSEEK_TOOLS_API_KEY', value: '' },
      { name: 'DEEPSEEK_API_KEY', value: '' },
      { name: 'DEEPSEEK_FETCH_API_KEY', value: '' },
      { name: 'MCP_DEEPSEEK_FETCH_URL', value: '' },
      { name: 'MCP_SEARCH_ENGINE', value: 'auto' },
      { name: 'MCP_BROWSER_FETCH', value: 'false' },
    ],
  }]))
  assert.equal(result.plugins, plugins)
  assert.equal(result.modelKey, modelKey)
  assert.deepEqual(result.args, ['--fixture-option'])
  assert.equal(result.stderr, '')
})

test('retain local overrides and give T3 servers priority', t => {
  const { run, local } = fixture(t)
  const ownDeepwiki = http('deepwiki', 'custom-wiki')
  const extra = { name: 'extra', command: 'stdio-tool', args: [], env: [], disabled: false }
  const ownSearch = http('free_search', 'custom-search')
  writeFileSync(local, JSON.stringify([ownDeepwiki, extra, ownSearch]))
  const methods = ['session/new', 'session/load', 'session/resume', 'session/fork']
  const supplied = [http('deepwiki', 'from-t3')]
  const result = run({
    lines: [...methods.map(method => session(supplied, method)), session([], 'session/prompt')],
  })
  const { disabled, ...forwarded } = extra
  assert.deepEqual(result.lines.map(line => JSON.parse(line)), [
    ...methods.map(method => session([...supplied, forwarded, ownSearch], method)),
    session([], 'session/prompt'),
  ])
})

test('respect free_search and legacy upstream engine exclusions', t => {
  const { run, local } = fixture(t)
  const custom = http('custom')
  for (const name of ['free_search', 'exa', 'tavily']) {
    writeFileSync(local, JSON.stringify([custom]))
    const env = { DEEPSEEK_DISABLE_MCP: ` ${name} ` }
    assert.deepEqual(JSON.parse(run({ env }).lines[0]), session([custom]))
    writeFileSync(local, JSON.stringify([custom, { name, disabled: true }]))
    assert.deepEqual(JSON.parse(run().lines[0]), session([custom]))
  }
})

test('normalize optional transports to the ACP wire format', t => {
  const { run, local } = fixture(t)
  const env = { DEEPSEEK_DISABLE_MCP: 'free_search' }
  const url = 'https://example.invalid/mcp'
  writeFileSync(local, JSON.stringify([
    { name: 'local', type: 'stdio', command: 'fixture' },
    { name: 'docs', type: 'http', url },
  ]))
  assert.deepEqual(JSON.parse(run({ env }).lines[0]).params.mcpServers, [
    { name: 'local', command: 'fixture', args: [], env: [] },
    { name: 'docs', type: 'http', url, headers: [] },
  ])
  writeFileSync(local, JSON.stringify([{ name: 'legacy', type: 'sse', url }]))
  const result = run()
  assert.match(result.stderr, /Invalid MCP server entry/)
  assert.deepEqual(JSON.parse(result.lines[0]).params.mcpServers, [])
})

test('a custom base list replaces bundled search and still permits local overrides', t => {
  const { run, base, local } = fixture(t)
  const custom = http('context7', 'custom')
  writeFileSync(base, JSON.stringify([http('context7'), http('deepwiki')]))
  writeFileSync(local, JSON.stringify([custom, { name: 'deepwiki', disabled: true }]))
  const result = run({ env: { DEEPSEEK_MCP_SERVERS_FILE: base } })
  assert.deepEqual(result.lines, [JSON.stringify(session([custom]))])
})

test('a missing upstream entry skips only search and tells the user how to install it', t => {
  const { run, local, entry } = fixture(t)
  const custom = http('custom')
  writeFileSync(local, JSON.stringify([custom]))
  unlinkSync(entry)
  const result = run()
  assert.deepEqual(JSON.parse(result.lines[0]), session([custom]))
  assert.match(result.stderr, /dsh-free-search@1\.7\.0.*without --skip-install/)
})

test('malformed MCP configuration suppresses bundled search and omits raw diagnostics', t => {
  const { run, local, base } = fixture(t)
  const privateValue = 'PRIVATE_FIXTURE_VALUE'

  for (const raw of [privateValue, JSON.stringify([{ type: 'http', header: privateValue }]),
    JSON.stringify([{ name: 'exa', type: 'http', headers: privateValue }])]) {
    writeFileSync(local, raw)
    const result = run()
    assert.deepEqual(JSON.parse(result.lines[0]), session([]))
    assert.match(result.stderr, /MCP/)
    assert.ok(!JSON.stringify(result).includes(privateValue))
  }

  writeFileSync(local, '[]')
  writeFileSync(base, privateValue)
  const result = run()
  assert.match(result.stderr, /invalid base MCP config/)
  assert.ok(!JSON.stringify(result).includes(privateValue))
})

test('pass even malformed ACP plugin declarations through unchanged', t => {
  const { run } = fixture(t)
  const plugins = 'MALFORMED_PLUGIN_DECLARATION'
  const result = run({ env: { DEEPSEEK_ACP_PLUGINS: plugins } })
  assert.equal(result.plugins, plugins)
  assert.equal(result.stderr, '')
  assert.equal(JSON.parse(result.lines[0]).params.mcpServers[0].name, 'free_search')
})
