import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 't3-doctor-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const settings = join(home, '.t3', 'userdata', 'settings.json')
  const servers = join(home, 'servers.json')
  const local = join(home, 'local.json')
  put(local, [])
  const env = {
    HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot,
    DSH_HOME: join(home, 'shell'), DEEPSEEK_MCP_SERVERS_FILE: servers,
    DEEPSEEK_MCP_SERVERS_LOCAL_FILE: local,
  }
  async function run(arg, status = 0) {
    // Check the subprocess home before any setup code can access files.
    const check = 'import {homedir} from "node:os"; if(homedir()!==process.env.HOME)process.exit(99)'
    const result = await promisify(execFile)(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(check),
      helper, arg,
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
