import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
function put(file, value, mode) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode })
}

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 't3-doctor-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const settings = join(home, '.t3', 'userdata', 'settings.json')
  const servers = join(home, 'servers.json')
  const local = join(home, 'local.json')
  const piModels = join(home, '.pi', 'agent', 'models.json')
  const piBinary = join(home, 'test bin', process.platform === 'win32' ? 'pi.cmd' : 'pi')
  put(local, [])
  put(piBinary, 'Installer should locate this file without running it.', 0o755)
  const env = {
    HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot,
    PATH: dirname(piBinary),
    DSH_HOME: join(home, 'shell'), DEEPSEEK_MCP_SERVERS_FILE: servers,
    DEEPSEEK_MCP_SERVERS_LOCAL_FILE: local,
  }
  async function run(arg, status = 0, ...extraArgs) {
    // Check the subprocess home before any setup code can access files.
    const check = 'import {homedir} from "node:os"; if(homedir()!==process.env.HOME)process.exit(99)'
    const result = await promisify(execFile)(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(check),
      helper, arg, ...extraArgs,
    ], { env, cwd: home, timeout: 6000 }).catch(error => error)
    const output = result.stdout + result.stderr
    assert.ok(!output.includes(secret), 'diagnostics exposed the private fixture')
    assert.equal(result.code ?? (result.killed ? -1 : 0), status, output)
    return output
  }
  return { home, settings, servers, local, piModels, piBinary, env, run }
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

test('doctor accepts JSON and chunked open SSE initialization, rejects failed handshakes', async t => {
  const { servers, run } = fixture(t)
  const server = createServer((req, res) => {
    const route = req.url.split('?')[0].slice(1)
    req.resume()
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
  const failures = ['401', '404', '429', 'error', 'wrong', 'incomplete']
  put(servers, failures.map(entry))
  const output = await run('--check-mcp', 1)
  for (const name of failures) assert.match(output, new RegExp('FAIL +MCP ' + name))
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

test('T3 configure/check use instance DSH_HOME, validate paths and keep arguments private', async t => {
  const { home, settings, env, run } = fixture(t)
  const instance = join(home, 'instance')
  for (const profile of [instance, env.DSH_HOME]) {
    put(join(profile, 'deepseek-acp', 'settings.yaml'),
      'llm-pi-ai:\n  providers:\n    ' + (profile === instance ? 'correct' : 'wrong') + ':\n')
  }
  const harness = { environment: [{ name: 'DSH_HOME', value: instance }, { name: 'DEEPSEEK_API_KEY', value: '  ' }] }
  env.KIMI_BASE_URL = 'https://kimi.invalid/v1'
  env.KIMI_API_KEY = secret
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

test('configure creates Kimi from explicit input, preserves launch arguments and stays idempotent', async t => {
  const { env, settings, piModels, run } = fixture(t)
  const url = 'https://kimi.invalid/v1'
  const userArgs = '  --api-key "' + secret + ' --no-skills" --no-mcp -- "hello world"'
  const updatedArgs = '--api-key "' + secret + ' --no-skills" --no-extensions -- "hello world"'
  put(settings, { providerInstances: { pi: { config: { launchArgs: userArgs } } } })
  const initialSettings = readFileSync(settings, 'utf8')
  const beforeCheck = await run('--check-t3', 2)
  assert.match(beforeCheck, /WARN +Check the Pi launch args/)
  assert.match(beforeCheck, /KIMI_BASE_URL/)
  assert.equal(readFileSync(settings, 'utf8'), initialSettings)
  assert.equal(existsSync(dirname(piModels)), false)
  await run('--configure-t3')
  assert.equal(existsSync(piModels), false)
  assert.equal(JSON.parse(readFileSync(settings, 'utf8')).providerInstances.pi.config.launchArgs, updatedArgs)

  for (const invalid of ['not-a-url', 'https://user:' + secret + '@kimi.invalid/v1', url + '?key=' + secret]) {
    env.KIMI_BASE_URL = invalid
    assert.match(await run('--configure-t3'), /KIMI_BASE_URL/)
    assert.equal(existsSync(piModels), false)
  }
  env.KIMI_BASE_URL = url
  env.T3_TEAM_KIMI_PROVIDER = 'kimi-api'
  assert.match(await run('--configure-t3'), /T3_TEAM_KIMI_PROVIDER must name an existing provider/)
  assert.match(await run('--check-t3', 2), /T3_TEAM_KIMI_PROVIDER must name an existing provider/)
  assert.equal(existsSync(dirname(piModels)), false)
  delete env.T3_TEAM_KIMI_PROVIDER
  assert.match(await run('--configure-t3'), /KIMI_API_KEY is missing/)
  const written = readFileSync(piModels, 'utf8')
  const { providers: { 'kimi-api': provider } } = JSON.parse(written)
  assert.equal(provider.baseUrl, url)
  assert.equal(provider.api, 'openai-completions')
  assert.equal(provider.apiKey, '$KIMI_API_KEY')
  assert.deepEqual(provider.models, [{
    id: 'kimi-k3.2-flash', name: 'kimi-k3.2-flash', api: 'openai-completions',
    compat: { supportsDeveloperRole: false, supportsReasoningEffort: true },
    input: ['text', 'image'], contextWindow: 1048576, maxTokens: 131072, reasoning: true,
    thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' },
  }])
  assert.match(await run('--check-t3', 2), /KIMI_API_KEY is missing/)

  env.KIMI_API_KEY = env.DEEPSEEK_API_KEY = secret
  const configured = await run('--configure-t3')
  assert.doesNotMatch(configured, /BACKUP|UPDATED/)
  const doctor = await run('--check-t3')
  assert.match(doctor, /OK +Pi Kimi model kimi-api\/kimi-k3.2-flash/)
  assert.doesNotMatch(configured + doctor, /kimi\.invalid/)
  assert.equal(readFileSync(piModels, 'utf8'), written)
  assert.deepEqual(readdirSync(dirname(piModels)), ['models.json'])
  assert.equal(readdirSync(dirname(settings)).filter(name => name.startsWith('settings.json.bak.')).length, 1)

  provider.models[0].thinkingLevelMap.low = null
  put(piModels, { providers: { 'kimi-api': provider } })
  const unsupported = readFileSync(piModels, 'utf8')
  assert.match(await run('--check-t3', 2), /must support thinking: low/)
  assert.match(await run('--configure-t3'), /must support thinking: low/)
  assert.equal(readFileSync(piModels, 'utf8'), unsupported)
})

test('Pi loads the installed search plugins from its agent directory and removes stale entries', async t => {
  const { home, env, settings, piModels, run } = fixture(t)
  const agent = join(home, "active Pi's profile")
  const ignored = join(home, 'other pi')
  const entry = (dir, path) => join(dir, 'npm', 'node_modules', path)
  const web = entry(agent, 'pi-web-access/dist/index.js')
  const context = entry(agent, '@dreki-gg/pi-context7/extensions/context7/index.ts')
  const fff = entry(agent, '@ff-labs/pi-fff/src/index.ts')
  const quote = path => '"' + (process.platform === 'win32' ? path.replace(/\\/g, '/') : path) + '"'
  put(web, 'throw Error("search fixture must not run")')
  put(context, '')
  put(fff, '')
  put(entry(agent, 'unrelated/index.js'), '')
  env.PI_CODING_AGENT_DIR = ignored
  env.KIMI_BASE_URL = 'https://kimi.invalid/v1'
  env.KIMI_API_KEY = env.DEEPSEEK_API_KEY = secret

  const userArgs = '--api-key "--no-extensions" --name "search profile" --extension "./custom ext.ts"'
  const suffix = '-- "--no-mcp --fff-mode override"'
  put(settings, { providerInstances: { pi: {
    environment: [{ name: 'PI_CODING_AGENT_DIR', value: agent }],
    config: { binaryPath: 'pi', launchArgs: userArgs + ' --no-mcp ' + suffix },
  } } })
  const readArgs = () => JSON.parse(readFileSync(settings, 'utf8')).providerInstances.pi.config.launchArgs
  await run('--configure-t3')
  const base = userArgs + ' --no-extensions'
  assert.equal(readArgs(), base + ' -e ' + [web, context, fff].map(quote).join(' -e ') +
    ' --fff-mode tools-only ' + suffix)
  assert.equal(existsSync(piModels), false)
  assert.equal(existsSync(ignored), false)
  assert.equal(existsSync(join(agent, 'models.json')), true)
  assert.match(await run('--check-t3'), /OK +T3 Code Pi launchArgs/)
  assert.doesNotMatch(await run('--configure-t3'), /BACKUP|UPDATED/)

  rmSync(fff)
  rmSync(web)
  const stale = readArgs()
  assert.match(await run('--check-t3', 2), /Check the Pi launch args/)
  assert.equal(readArgs(), stale)
  await run('--configure-t3')
  assert.equal(readArgs(), base + ' -e ' + quote(context) + ' ' + suffix)
  await run('--check-t3')

  const moved = join(home, 'new Pi profile')
  const movedWeb = entry(moved, 'pi-web-access/dist/index.js')
  put(movedWeb, '')
  const data = JSON.parse(readFileSync(settings, 'utf8'))
  data.providerInstances.pi.config.launchArgs = '--agent-dir ' + quote(moved) + ' ' + readArgs()
  put(settings, data)
  await run('--configure-t3')
  assert.equal(readArgs(), '--agent-dir ' + quote(moved) + ' ' + base + ' -e ' + quote(movedWeb) + ' ' + suffix)
  assert.equal(existsSync(join(moved, 'models.json')), true)
  await run('--check-t3')
})

test('Pi keeps explicit search extensions and custom FFF mode with a configured binary', async t => {
  const { env, settings, piBinary, piModels, run } = fixture(t)
  env.PATH = join(dirname(piBinary), 'missing')
  env.KIMI_BASE_URL = 'https://kimi.invalid/v1'
  env.KIMI_API_KEY = env.DEEPSEEK_API_KEY = secret
  const nodeModules = join(dirname(piModels), 'npm', 'node_modules')
  const web = join(nodeModules, 'pi-web-access', 'dist', 'index.js')
  put(web, '')
  put(join(nodeModules, '@ff-labs', 'pi-fff', 'src', 'index.ts'), '')
  const launchArgs = "--extension='npm:pi-web-access' -e npm:@ff-labs/pi-fff --fff-mode=override --no-extensions"
  const managedWeb = '-e "' + (process.platform === 'win32' ? web.replace(/\\/g, '/') : web) + '" '
  put(settings, { providerInstances: { pi: { config: { binaryPath: piBinary, launchArgs: managedWeb + launchArgs } } } })
  assert.match(await run('--configure-t3'), /OK +T3 Code Pi launchArgs/)
  const configured = readFileSync(settings, 'utf8')
  assert.equal(JSON.parse(configured).providerInstances.pi.config.launchArgs, launchArgs)
  assert.match(await run('--check-t3'), /OK +Pi Kimi model/)
  assert.doesNotMatch(await run('--configure-t3'), /BACKUP|UPDATED/)
  assert.equal(readFileSync(settings, 'utf8'), configured)
})

test('DSH configuration and doctor succeed when Pi is missing, disabled, or skipped', async t => {
  for (const scenario of ['absent', 'missing executable', 'disabled', '--no-pi']) {
    await t.test(scenario, async t => {
      const { home, env, settings, piModels, run } = fixture(t)
      env.KIMI_BASE_URL = 'https://kimi.invalid/v1'
      env.KIMI_API_KEY = env.DEEPSEEK_API_KEY = secret
      if (scenario === 'absent' || scenario === 'missing executable') env.PATH = join(home, 'missing bin')
      const pi = scenario === 'absent' ? undefined : {
        enabled: scenario !== 'disabled',
        config: { launchArgs: '--no-mcp', binaryPath: 'pi' },
      }
      if (pi) put(settings, { providerInstances: { pi } })
      const extra = scenario === '--no-pi' ? ['--no-pi'] : []
      const configured = await run('--configure-t3', 0, ...extra)
      const checked = await run('--check-t3', 0, ...extra)
      assert.match(configured, /Pi setup and checks skipped/)
      assert.match(checked, /OK +T3 Code settings points DeepSeek Harness to proxy/)
      assert.doesNotMatch(configured + checked, /WARN|Pi Kimi|Pi launchArgs/)
      assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')).providerInstances.pi, pi)
      assert.equal(existsSync(dirname(piModels)), false)
    })
  }
})

test('configure merges Kimi without changing existing models or malformed files', async t => {
  const { home, env, settings, piModels, run } = fixture(t)
  env.PI_CODING_AGENT_DIR = join(home, 'unused')
  env.KIMI_BASE_URL = 'https://ignored.invalid/v1'
  const agentDir = join(home, 'instance pi')
  const models = join(agentDir, 'models.json')
  put(settings, { providerInstances: { pi: {
    environment: [{ name: 'PI_CODING_AGENT_DIR', value: agentDir }, { name: 'USER_KIMI_KEY', value: secret }],
    config: { launchArgs: '--no-extensions', customField: true },
  } } })
  const original = { custom: 42, providers: {
    other: { models: [{ id: 'kimi-k3.2-flash-preview', name: 'kimi-k3.2-flash' }] },
    'kimi-api': { baseUrl: 'https://existing.invalid/v1', api: 'openai-completions',
      apiKey: '$USER_KIMI_KEY', models: [{ id: 'existing', custom: secret }] },
  } }
  put(models, original)
  const before = readFileSync(models, 'utf8')
  await run('--configure-t3')
  const merged = JSON.parse(readFileSync(models, 'utf8'))
  const kimi = merged.providers['kimi-api']
  const backedUp = readdirSync(agentDir).filter(name => name.startsWith('models.json.bak.'))
  assert.equal(backedUp.length, 1)
  assert.equal(readFileSync(join(agentDir, backedUp[0]), 'utf8'), before)
  assert.equal(kimi.models.pop().id, 'kimi-k3.2-flash')
  assert.deepEqual(merged, original)
  assert.equal(existsSync(piModels), false)
  assert.equal(existsSync(env.PI_CODING_AGENT_DIR), false)
  assert.equal(JSON.parse(readFileSync(settings, 'utf8')).providerInstances.pi.config.customField, true)

  kimi.models.push({ id: 'kimi-k3.2-flash', name: 'Keep my model' })
  for (const content of [merged, secret + '...', { providers: [] }, { providers: { 'kimi-api': { models: {} } } }]) {
    put(models, content)
    const prior = readFileSync(models, 'utf8')
    const output = await run('--configure-t3')
    if (content !== merged) assert.match(output, /could not read models\.json/)
    assert.equal(readFileSync(models, 'utf8'), prior)
    assert.equal(readdirSync(agentDir).filter(name => name.startsWith('models.json.bak.')).length, 1)
  }
  const invalidMode = await run('--check-t3', 2)
  assert.match(invalidMode, /could not read models\.json/)
})

test('Kimi reuses an exact match under a custom Pi provider and validates its settings', async t => {
  const { env, settings, piModels, run } = fixture(t)
  env.DEEPSEEK_API_KEY = secret
  put(settings, { providerInstances: { pi: { config: { launchArgs: '--no-extensions' } } } })
  const model = {
    id: 'kimi-k3.2-flash', api: 'openai-completions', baseUrl: 'https://custom.invalid/v1',
    apiKey: '${CUSTOM_KIMI_KEY}', reasoning: true,
  }
  const config = overrides => JSON.stringify({ providers: {
    'kimi-api': { models: [{ id: 'KIMI-K3.2-FLASH', name: model.id }] },
    custom: { apiKey: secret, models: [{ ...model, ...overrides }] },
  } }, null, 2)
  const original = config()
  put(piModels, original)
  const missingKey = /custom\/kimi-k3\.2-flash API key environment variable CUSTOM_KIMI_KEY is missing/
  assert.match(await run('--configure-t3'), missingKey)
  assert.match(await run('--check-t3', 2), missingKey)
  env.CUSTOM_KIMI_KEY = secret
  for (const mode of ['--configure-t3', '--check-t3']) {
    const output = await run(mode)
    assert.match(output, /OK +Pi Kimi model custom\/kimi-k3\.2-flash/)
    assert.doesNotMatch(output, /custom\.invalid/)
  }
  assert.equal(readFileSync(piModels, 'utf8'), original)

  for (const [overrides, warning] of [
    [{ api: '' }, /custom\/kimi-k3\.2-flash needs an API and base URL/],
    [{ thinkingLevelMap: { low: null } }, /custom\/kimi-k3\.2-flash must support thinking: low/],
  ]) {
    const invalid = config(overrides)
    put(piModels, invalid)
    assert.match(await run('--configure-t3'), warning)
    assert.match(await run('--check-t3', 2), warning)
    assert.equal(readFileSync(piModels, 'utf8'), invalid)
  }
  assert.deepEqual(readdirSync(dirname(piModels)), ['models.json'])
})

test('Kimi prefers an exact kimi-api match and allows an explicit custom provider', async t => {
  const { env, settings, piModels, run } = fixture(t)
  env.DEEPSEEK_API_KEY = secret
  put(settings, { providerInstances: { pi: { config: { launchArgs: '--no-extensions' } } } })
  const provider = {
    api: 'openai-completions', baseUrl: 'https://kimi.invalid/v1', apiKey: secret,
    models: [{ id: 'kimi-k3.2-flash', reasoning: true }],
  }
  const original = JSON.stringify({ providers: { custom: provider, 'kimi-api': provider } }, null, 2)
  put(piModels, original)
  for (const mode of ['--configure-t3', '--check-t3']) {
    assert.match(await run(mode), /OK +Pi Kimi model kimi-api\/kimi-k3\.2-flash/)
  }
  env.T3_TEAM_KIMI_PROVIDER = 'custom'
  for (const mode of ['--configure-t3', '--check-t3']) {
    assert.match(await run(mode), /OK +Pi Kimi model custom\/kimi-k3\.2-flash/)
  }
  assert.equal(readFileSync(piModels, 'utf8'), original)
  assert.deepEqual(readdirSync(dirname(piModels)), ['models.json'])
})

test('Kimi ambiguity or an invalid provider override leaves Pi models untouched', async t => {
  const { env, settings, piModels, run } = fixture(t)
  env.DEEPSEEK_API_KEY = secret
  env.KIMI_BASE_URL = 'https://unused.invalid/v1'
  put(settings, { providerInstances: { pi: { config: { launchArgs: '--no-extensions' } } } })
  const provider = {
    api: 'openai-completions', baseUrl: 'https://custom.invalid/v1', apiKey: secret,
    models: [{ id: 'kimi-k3.2-flash', reasoning: true }],
  }
  const original = JSON.stringify({ providers: {
    first: provider, ['__proto__']: provider,
    'kimi-api': { models: [{ id: 'kimi-k3.2-flash-preview' }] },
  } }, null, 2)
  put(piModels, original)

  const ambiguous = /matches multiple providers.*Set T3_TEAM_KIMI_PROVIDER/
  assert.match(await run('--configure-t3'), ambiguous)
  assert.match(await run('--check-t3', 2), ambiguous)
  for (const invalid of ['kimi-api', 'constructor', secret]) {
    env.T3_TEAM_KIMI_PROVIDER = invalid
    const warning = /T3_TEAM_KIMI_PROVIDER must name an existing provider/
    assert.match(await run('--configure-t3'), warning)
    assert.match(await run('--check-t3', 2), warning)
  }
  env.T3_TEAM_KIMI_PROVIDER = '__proto__'
  assert.match(await run('--configure-t3'), /OK +Pi Kimi model __proto__\/kimi-k3\.2-flash/)
  assert.match(await run('--check-t3'), /OK +Pi Kimi model __proto__\/kimi-k3\.2-flash/)
  assert.equal(readFileSync(piModels, 'utf8'), original)
  assert.deepEqual(readdirSync(dirname(piModels)), ['models.json'])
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
