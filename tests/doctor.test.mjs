import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const root = resolve(import.meta.dirname, '..')
const helper = join(root, 'setup-helper.mjs')
const proxy = join(root, 'deepseek-acp-mcp-proxy.mjs')
const secret = 'DOCTOR_PRIVATE_VALUE'
const rpc = {
  jsonrpc: '2.0', id: 1,
  result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fixture', version: '1' } },
}
function put(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

function fixture(t, { isolatedPackage = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 't3-doctor-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const settings = join(home, '.t3', 'userdata', 'settings.json')
  const servers = join(home, 'servers.json')
  const local = join(home, 'local.json')
  put(local, [])
  const packageRoot = isolatedPackage ? join(home, 'package') : root
  if (isolatedPackage) {
    mkdirSync(packageRoot)
    copyFileSync(helper, join(packageRoot, 'setup-helper.mjs'))
    copyFileSync(proxy, join(packageRoot, 'deepseek-acp-mcp-proxy.mjs'))
  }
  const env = {
    HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot,
    PATH: join(home, 'test bin'),
    DSH_HOME: join(home, 'shell'), DEEPSEEK_MCP_SERVERS_FILE: servers,
    DEEPSEEK_MCP_SERVERS_LOCAL_FILE: local,
  }
  async function run(arg, status = 0, ...extraArgs) {
    // Check the subprocess home before any setup code can access files.
    let check = 'import {homedir} from "node:os"; if(homedir()!==process.env.HOME)process.exit(99);'
    if (arg === '--check-free-search') check += 'globalThis.fetch = () => { throw new Error("Network disabled"); };'
    const result = await promisify(execFile)(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(check),
      join(packageRoot, 'setup-helper.mjs'), arg, ...extraArgs,
    ], { env, cwd: home, timeout: 6000 }).catch(error => error)
    const output = result.stdout + result.stderr
    assert.ok(!output.includes(secret), 'diagnostics exposed the private fixture')
    assert.equal(result.code ?? (result.killed ? -1 : 0), status, output)
    return output
  }
  return { home, settings, servers, local, env, run }
}

test('version check requires a real ACP bin and package metadata', async t => {
  const { home, env, run } = fixture(t)
  env.DEEPSEEK_ACP_BIN = join(home, 'lib', 'bin.js')
  await run('--check', 1)
  put(env.DEEPSEEK_ACP_BIN, 'throw Error("do not execute this fixture")')
  await run('--check', 1)
  put(join(home, 'package.json'), { name: 'deepseek-acp', version: '0.14.0' })
  await run('--check')
})

test('doctor accepts JSON and chunked SSE and warns on optional MCP failures', async t => {
  const { servers, run } = fixture(t)
  const server = createServer((req, res) => {
    const route = req.url.split('?')[0].slice(1)
    req.resume()
    if (route === 'disconnect') return res.destroy()
    if (route === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      res.write(': ping\r\n\r\ndata: {"jsonrpc":"2.0","method":"notice"}\n\ndata: {"id":1,\r\ndata: "jsonrpc":')
      setTimeout(() => res.write('"2.0","result":' + JSON.stringify(rpc.result) + '}\r\n\r\n'), 20)
      return // The client must cancel the stream before EOF.
    }
    res.writeHead(Number(route) || 200, { 'Content-Type': 'application/json' })
    const bodies = {
      success: rpc,
      error: { jsonrpc: '2.0', id: 1, error: { message: secret, code: -32000 } },
      wrong: { ...rpc, id: 2 },
      incomplete: { ...rpc, result: {} },
    }
    res.end(JSON.stringify(bodies[route] ?? secret))
  })
  server.listen(0, '127.0.0.1')
  t.after(() => { server.closeAllConnections(); server.close() })
  await once(server, 'listening')
  const entry = name => ({ type: 'http', name, url: `http://127.0.0.1:${server.address().port}/${name}?key=${secret}` })
  put(servers, [entry('success'), entry('events'), { name: 'tool', command: secret }])
  const success = await run('--check-mcp')
  assert.match(success, /NOTE +MCP tool/)
  assert.doesNotMatch(success, /127\.0\.0\.1/)
  assert.doesNotMatch(success, /WARN|FAIL/)
  const failures = ['401', '404', '429', 'error', 'wrong', 'incomplete', 'disconnect']
  put(servers, [entry('success'), ...failures.map(entry)])
  const output = await run('--check-mcp')
  assert.match(output, /OK +MCP success/)
  assert.doesNotMatch(output, /FAIL/)
  for (const name of failures) assert.match(output, new RegExp('WARN +MCP ' + name))
})

test('doctor fails on missing or malformed configs without echoing JSON excerpts', async t => {
  const { servers, local, run } = fixture(t)
  await run('--check-mcp', 1)
  put(servers, [{ name: 'missing-url', type: 'http' }])
  await run('--check-mcp', 1)
  put(servers, [])
  put(local, secret + '...')
  await run('--check-mcp', 1)
})

test('doctor accepts an empty optional MCP list', async t => {
  const { servers, run } = fixture(t)
  put(servers, [])
  assert.doesNotMatch(await run('--check-mcp'), /WARN|FAIL/)
})

test('doctor respects instance MCP exclusions regardless of ACP plugin declarations', async t => {
  const { settings, servers, run } = fixture(t)
  put(servers, [{ name: 'private', type: 'http', url: 'invalid' }])
  const environment = [
    { name: 'DEEPSEEK_DISABLE_MCP', value: 'private' },
    { name: 'DEEPSEEK_ACP_PLUGINS', value: secret },
  ]
  put(settings, { providerInstances: { acpRegistry_deepseek_harness: { environment } } })
  assert.match(await run('--check-mcp'), /No optional MCP/)
})

test('doctor verifies upstream search metadata and entry point without executing it', async t => {
  const { run, home, env } = fixture(t, { isolatedPackage: true })
  env.DEEPSEEK_ACP_PLUGINS = secret
  const search = join(home, 'package', '.runtime', 'node_modules', 'dsh-free-search')
  const metadata = join(search, 'package.json')
  const pkg = { name: 'dsh-free-search', version: '1.7.0', bin: { 'dsh-free-search-mcp': 'bin/mcp.js' } }
  const missing = /FAIL +Missing or incomplete dsh-free-search@1\.7\.0.*without --skip-install.*without -SkipInstall/
  assert.match(await run('--check-free-search', 1), missing)
  assert.equal(await run('--check-free-search', 1, '--quiet'), '')
  put(metadata, pkg)
  assert.match(await run('--check-free-search', 1), missing)
  put(join(search, 'bin', 'mcp.js'), 'throw Error("Do not execute this fixture")')
  for (const file of ['mcp_engines.js', 'mcp_server.js']) {
    assert.match(await run('--check-free-search', 1), missing)
    put(join(search, 'lib', file), '// fixture')
  }
  put(metadata, { ...pkg, version: '1.8.0' })
  assert.match(await run('--check-free-search', 1), missing)
  put(metadata, { ...pkg, bin: { 'dsh-free-search-mcp': 'bin/unexpected.js' } })
  assert.match(await run('--check-free-search', 1), missing)
  put(metadata, pkg)
  assert.match(await run('--check-free-search'), /OK +dsh-free-search@1\.7\.0 stdio entry bin\/mcp\.js verified \(offline\)/)
})

test('T3 configure/check use instance DSH_HOME, validate paths and keep arguments private', async t => {
  const { home, settings, env, run } = fixture(t)
  const instance = join(home, 'instance')
  for (const profile of [instance, env.DSH_HOME]) {
    put(join(profile, 'deepseek-acp', 'settings.yaml'),
      'llm-pi-ai:\n  providers:\n    ' + (profile === instance ? 'correct' : 'wrong') + ':\n      apiKeyEnv: DEEPSEEK_API_KEY\n')
  }
  const harness = { environment: [{ name: 'DSH_HOME', value: instance }, { name: 'DEEPSEEK_API_KEY', value: '  ' }] }
  put(settings, { providerInstances: {
    acpRegistry_deepseek_harness: harness, pi: { config: { launchArgs: '--api-key ' + secret } },
  } })
  await run('--configure-t3')
  const data = JSON.parse(readFileSync(settings, 'utf8'))
  const inst = data.providerInstances.acpRegistry_deepseek_harness
  assert.equal(inst.environment.find(e => e.name === 'DEEPSEEK_ACP_PROVIDER').value, 'correct')
  assert.ok(data.providerInstances.pi.config.launchArgs.includes(secret))
  put(join(env.DSH_HOME, '.credentials.yaml'), 'DEEPSEEK_API_KEY: wrong')
  const keyFile = join(instance, '.credentials.yaml')
  for (const value of ['', '""', "' '", 'null', '# ignored']) {
    put(keyFile, 'DEEPSEEK_API_KEY: ' + value)
    await run('--check-t3', 2)
  }
  put(keyFile, 'DEEPSEEK_API_KEY: "' + secret + '" # demo')
  await run('--check-t3')
  inst.config.commandPath = join(home, 'missing', 'node')
  put(settings, data)
  await run('--check-t3', 2)
  inst.config.commandPath = process.execPath
  inst.config.commandArgs = [join(home, 'missing', 'deepseek-acp-mcp-proxy.mjs')]
  put(settings, data)
  await run('--check-t3', 2)
  put(settings, secret + '...')
  await run('--configure-t3', 1)
})

test('DSH uses provider-specific secrets and identifies explicitly configured optional models', async t => {
  const { env, settings, run } = fixture(t)
  const profile = join(env.DSH_HOME, 'deepseek-acp', 'settings.yaml')
  const profileContent = [
    'llm-pi-ai:',
    '  providers:',
    '    gateway:',
    '      baseURL: https://relay.invalid/v1',
    '      apiKeyEnv: "GATEWAY_KEY" # credential reference',
    '      models:',
    '        - id: kimi-k3.2-flash',
    '          aliases:',
    '            - id: gemini-4-carbon',
    '        - id: gemini-4-neon',
  ].join('\n')
  put(profile, profileContent)
  await run('--configure-t3')
  const inst = JSON.parse(readFileSync(settings, 'utf8')).providerInstances.acpRegistry_deepseek_harness
  assert.equal(inst.environment.find(entry => entry.name === 'DEEPSEEK_ACP_PROVIDER').value, 'gateway')
  put(join(env.DSH_HOME, '.env'), 'GATEWAY_KEY=' + secret)
  const missingKey = await run('--check-t3', 2)
  assert.match(missingKey, /WARN +Missing GATEWAY_KEY/)
  assert.doesNotMatch(missingKey, /DEEPSEEK_API_KEY|gemini-4-carbon/)
  assert.match(missingKey, /DSH settings declare kimi-k3\.2-flash/)
  assert.match(missingKey, /DSH settings declare gemini-4-neon/)

  env.GATEWAY_KEY = secret
  assert.match(await run('--check-t3'), /OK +GATEWAY_KEY provided via environment/)
  delete env.GATEWAY_KEY
  put(join(env.DSH_HOME, '.credentials.yaml'), 'version: 1\nrefs:\n  GATEWAY_KEY: ' + secret)
  assert.match(await run('--check-t3'), /OK +DSH credential file has GATEWAY_KEY/)
  assert.equal(readFileSync(profile, 'utf8'), profileContent)

  inst.environment.find(entry => entry.name === 'DEEPSEEK_ACP_PROVIDER').value = 'unconfigured'
  put(settings, { providerInstances: { acpRegistry_deepseek_harness: inst } })
  assert.match(await run('--check-t3', 2), /WARN +The selected DSH provider could not be verified/)
})

test('DSH setup preserves an existing Pi provider, model file and explicit provider selector', async t => {
  const { env, home, settings, run } = fixture(t)
  const pi = {
    config: { launchArgs: '--no-mcp', binaryPath: join(home, 'pi') },
    environment: [{ name: 'CUSTOM_API_KEY', value: secret }],
  }
  const piDir = join(home, '.pi', 'agent')
  const originalModels = '{"custom":true}'
  put(join(piDir, 'models.json'), originalModels)
  const harnessId = 'acpRegistry_deepseek_harness'
  const model = { name: 'DEEPSEEK_ACP_MODEL', value: 'custom-model', sensitive: false }
  const provider = { name: 'DEEPSEEK_ACP_PROVIDER', value: 'custom', sensitive: false }
  put(settings, { providerInstances: {
    pi,
    [harnessId]: { environment: [model, provider] },
  } })
  put(join(env.DSH_HOME, 'deepseek-acp', 'settings.yaml'), 'llm-pi-ai:\n  providers:\n    custom:\n    other:\n')
  await run('--configure-t3', 0, '--no-pi')
  const updated = readFileSync(settings, 'utf8')
  const { providerInstances } = JSON.parse(updated)
  assert.deepEqual(providerInstances.pi, pi)
  assert.deepEqual(providerInstances[harnessId].environment.slice(0, 2), [model, provider])
  assert.equal(readFileSync(join(piDir, 'models.json'), 'utf8'), originalModels)
  assert.deepEqual(readdirSync(piDir), ['models.json'])
  await run('--configure-t3')
  assert.match(await run('--check-t3', 0, '--no-pi'), /Verify the selected DSH provider/)
  assert.equal(readFileSync(settings, 'utf8'), updated)
})

test('DSH setup accepts a fresh home and preserves a provider selector inherited from the launcher', async t => {
  const { home, env, settings, run } = fixture(t)
  env.DEEPSEEK_ACP_PROVIDER = 'custom'
  put(join(env.DSH_HOME, 'deepseek-acp', 'settings.yaml'), 'llm-pi-ai:\n  providers:\n    custom:\n')
  await run('--configure-t3')
  const { providerInstances } = JSON.parse(readFileSync(settings, 'utf8'))
  assert.equal(providerInstances.acpRegistry_deepseek_harness.environment.some(entry => entry.name === 'DEEPSEEK_ACP_PROVIDER'), false)
  assert.equal(Object.hasOwn(providerInstances, 'pi'), false)
  assert.equal(existsSync(join(home, '.pi')), false)
})

test('DSH doctor follows ACP legacy profile precedence and Azure provider migration', async t => {
  const { env, settings, run } = fixture(t)
  const legacy = join(env.DSH_HOME, 'settings.yaml')
  const imported = join(env.DSH_HOME, 'settings.yaml.imported')
  const current = join(env.DSH_HOME, 'deepseek-acp', 'settings.yaml')
  const oldAzure = 'llm-pi-ai:\n  providers:\n    azure-openai-responses:\n      apiKeyEnv: OLD_AZURE_KEY\n'
  put(legacy, 'llm-deepseek: {}\n')
  put(imported, oldAzure)
  env.OLD_AZURE_KEY = secret

  assert.match(await run('--configure-t3'), /SET +DEEPSEEK_ACP_PROVIDER/)
  const data = JSON.parse(readFileSync(settings, 'utf8'))
  const selector = data.providerInstances.acpRegistry_deepseek_harness.environment
    .find(entry => entry.name === 'DEEPSEEK_ACP_PROVIDER')
  assert.equal(selector.value, 'azure')
  assert.match(await run('--check-t3'), /OK +OLD_AZURE_KEY provided via environment/)

  const bothAzures = oldAzure + '    azure:\n      apiKeyEnv: NEW_AZURE_KEY\n'
  put(legacy, bothAzures)
  assert.match(await run('--check-t3', 2), /WARN +Missing NEW_AZURE_KEY/)
  env.NEW_AZURE_KEY = secret
  assert.match(await run('--check-t3'), /OK +NEW_AZURE_KEY provided via environment/)

  put(current, oldAzure)
  assert.match(await run('--check-t3', 2), /WARN +The selected DSH provider could not be verified/)
  selector.value = 'azure-openai-responses'
  put(settings, data)
  assert.match(await run('--check-t3'), /OK +OLD_AZURE_KEY provided via environment/)
  assert.equal(readFileSync(current, 'utf8'), oldAzure)
  assert.equal(readFileSync(imported, 'utf8'), oldAzure)
  assert.equal(readFileSync(legacy, 'utf8'), bothAzures)
})

for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]]) {
  test('proxy exits after ' + signal + ' while input is open', { skip: process.platform === 'win32', timeout: 5000 }, async t => {
    const { env } = fixture(t)
    const child = spawn(process.execPath, [proxy, 'console.log("ready"); process.stdin.resume()'], {
      env: { ...env, DEEPSEEK_ACP_BIN: '-e' },
    })
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
    await once(child.stdout, 'data')
    const exited = once(child, 'exit')
    child.kill(signal)
    assert.deepEqual(await exited, [code, null])
  })
}
