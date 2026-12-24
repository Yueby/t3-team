// Cross-platform helper called by install.ps1 / install.sh. Modes:
//   --check         verify deepseek-acp is installed and >= 0.14.0
//   --check-mcp     handshake the search MCPs from deepseek-mcp-servers.json
//   --check-t3      read-only check of T3 Code settings.json (DeepSeek Harness proxy, Pi launchArgs)
//   --configure-t3  write those T3 Code settings (backs up settings.json first)
// It edits only T3 Code's settings.json; it never modifies deepseek-acp or Pi itself.
import { spawnSync } from 'node:child_process'
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadExtraMcpServers, resolveDeepseekAcpBin } from './deepseek-acp-mcp-proxy.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const args = new Set(process.argv.slice(2))

const MIN_DEEPSEEK_ACP_VERSION = '0.14.0'

function compareSemver(a, b) {
  const pa = String(a).replace(/^v/, '').split('-')[0].split('.').map(Number)
  const pb = String(b).replace(/^v/, '').split('-')[0].split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const da = Number.isFinite(pa[i]) ? pa[i] : 0
    const db = Number.isFinite(pb[i]) ? pb[i] : 0
    if (da !== db) return da - db
  }
  return 0
}

function handleCheckDeepseekAcp() {
  let binPath
  try {
    binPath = resolveDeepseekAcpBin()
    if (!statSync(binPath).isFile()) throw new Error()
    accessSync(binPath, constants.R_OK)
  } catch {
    console.error('FAIL    deepseek-acp not found. Check DEEPSEEK_ACP_BIN or npm global installation.')
    return 1
  }

  const pkgPath = join(dirname(binPath), '..', 'package.json')
  if (!existsSync(pkgPath)) {
    console.error('FAIL    Cannot verify deepseek-acp version. Missing package.json.')
    return 1
  }

  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    const ver = pkg.version || '0.0.0'
    if (compareSemver(ver, MIN_DEEPSEEK_ACP_VERSION) >= 0) {
      console.log(`OK      deepseek-acp v${ver} (>= ${MIN_DEEPSEEK_ACP_VERSION}) (${binPath})`)
      return 0
    }
    console.error(
      `WARN    deepseek-acp v${ver} < ${MIN_DEEPSEEK_ACP_VERSION} (${binPath}) — upgrade with 'npm install -g deepseek-acp@latest' (or re-run install without -SkipInstall)`,
    )
    return 2
  } catch {
    console.error('WARN    cannot read deepseek-acp package.json')
    return 2
  }
}

const nonempty = value => typeof value === 'string' && value.trim().length > 0
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function initialized(message) {
  const result = message?.result
  return message?.jsonrpc === '2.0' && message.id === 1 && !('error' in message) &&
    nonempty(result?.protocolVersion) && isObject(result.capabilities) &&
    nonempty(result.serverInfo?.name) && nonempty(result.serverInfo.version)
}

async function checkInitializeResponse(response) {
  const sse = /^text\/event-stream\b/i.test(response.headers.get('content-type') || '')
  const decoder = new TextDecoder()
  let buffer = ''
  let size = 0
  // Early return cancels the response iterator even if the SSE connection stays open.
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 1024 * 1024) return false
    buffer += decoder.decode(chunk, { stream: true })
    if (!sse) continue
    const events = buffer.split(/\r?\n\r?\n/)
    buffer = events.pop()
    for (const event of events) {
      const data = Array.from(event.matchAll(/^data: ?(.*)$/gm), match => match[1]).join('\n')
      if (!data.trim()) continue
      const message = JSON.parse(data)
      if (message?.id === 1 && !message.method) return initialized(message)
    }
  }
  return !sse && initialized(JSON.parse(buffer + decoder.decode()))
}

function validPairs(pairs) {
  return pairs === undefined || (Array.isArray(pairs) &&
    pairs.every(pair => nonempty(pair?.name) && typeof pair.value === 'string'))
}

async function handleCheckMcp() {
  let servers
  try {
    servers = loadExtraMcpServers({ strict: true })
  } catch {
    console.error('FAIL    Missing or invalid MCP configuration. Check the base and local JSON arrays.')
    return 1
  }
  if (servers.length === 0) {
    console.log('WARN    No active MCP servers configured in deepseek-mcp-servers.json')
    return 0
  }
  const initPayload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 't3-team-doctor', version: '1.0' },
    },
  })
  let failures = 0
  await Promise.all(
    servers.map(async (server) => {
      const name = /^[\w.-]+$/.test(server.name) ? server.name : '(custom)'
      if ((!server.type || server.type === 'stdio') && !('url' in server) && nonempty(server.command) &&
          (server.args === undefined || (Array.isArray(server.args) && server.args.every(v => typeof v === 'string'))) &&
          validPairs(server.env)) {
        console.log(`NOTE    MCP ${name} stdio not probed`)
        return
      }
      if (server.type !== 'http' || !nonempty(server.url) || !/^https?:\/\//i.test(server.url) ||
          !URL.canParse(server.url) || !validPairs(server.headers)) {
        failures += 1
        console.error(`FAIL    MCP ${name} invalid configuration`)
        return
      }
      const headers = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      }
      if (Array.isArray(server.headers)) {
        for (const h of server.headers) {
          if (h?.name && typeof h.value === 'string') headers[h.name] = h.value
        }
      }
      const t0 = Date.now()
      try {
        const res = await fetch(server.url, {
          method: 'POST',
          headers,
          body: initPayload,
          signal: AbortSignal.timeout(8000),
        })
        if (!res.ok) await res.body?.cancel()
        if (res.ok && await checkInitializeResponse(res)) {
          console.log(`OK      MCP ${name} initialized HTTP ${res.status} (${Date.now() - t0}ms)`)
        } else {
          failures += 1
          console.error(`FAIL    MCP ${name} initialization failed (HTTP ${res.status})`)
        }
      } catch {
        failures += 1
        console.error(`FAIL    MCP ${name} unreachable, timed out, or invalid response`)
      }
    }),
  )
  return failures > 0 ? 1 : 0
}

function getT3SettingsPath() {
  return join(homedir(), '.t3', 'userdata', 'settings.json')
}

// In T3 Code, Pi can serve both as a top-level orchestrator and as a cross-driver fallback child
// (@fixer/@designer/@oracle). Launch it with --no-extensions so terminal Pi plugins (e.g.
// pi-subagents, interactive TUI extensions) do not collide with T3 Code, while keeping MCP servers,
// skills (~/.agents/skills/t3-team/SKILL.md), and context files (project AGENTS.md +
// ~/.pi/agent/AGENTS.md) enabled.
const PI_REQUIRED_FLAGS = ['--no-extensions']
const PI_OBSOLETE_FLAGS = ['--no-mcp', '--no-skills', '--no-context-files']

function splitArgs(value) {
  return typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : []
}

function hasPiBinary() {
  const probe = process.platform === 'win32' ? 'where' : 'which'
  return spawnSync(probe, ['pi'], { stdio: 'ignore' }).status === 0
}

// Lightweight zero-dependency reader for custom provider names under `llm-pi-ai.providers`
// in `~/.dsh/deepseek-acp/settings.yaml`.
function readDshAcpCustomProviders(dshHome) {
  const file = join(dshHome, 'deepseek-acp', 'settings.yaml')
  if (!existsSync(file)) return []
  try {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/)
    let inPiAi = false
    let inProviders = false
    let providersIndent = -1
    let keyIndent = -1
    const names = []
    for (const raw of lines) {
      const trimmed = raw.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const indent = raw.length - raw.trimStart().length
      if (indent === 0) {
        inPiAi = /^llm-pi-ai\s*:/.test(trimmed)
        inProviders = false
        providersIndent = -1
        keyIndent = -1
        continue
      }
      if (!inPiAi) continue
      if (!inProviders) {
        if (/^providers\s*:/.test(trimmed)) {
          inProviders = true
          providersIndent = indent
          keyIndent = -1
        }
        continue
      }
      if (indent <= providersIndent) {
        inProviders = false
        continue
      }
      if (keyIndent === -1) keyIndent = indent
      if (indent === keyIndent) {
        const m = trimmed.match(/^(['"]?)([A-Za-z0-9_.-]+)\1\s*:/)
        if (m) names.push(m[2])
      }
    }
    return names
  } catch {
    return []
  }
}

function hasCredential(file) {
  try {
    const raw = readFileSync(file, 'utf8').match(/^\s*DEEPSEEK_API_KEY[ \t]*:([^\r\n]*)/m)?.[1]
    const value = raw?.replace(/(^|\s)#.*$/, '').trim()
    if (!value || /^(?:null|~|\[\]|\{\})$/i.test(value)) return false
    if (/^['"]/.test(value)) return value.at(-1) === value[0] && nonempty(value.slice(1, -1))
    return true
  } catch {
    return false
  }
}

function validProxyCommand(config, proxyPath) {
  const node = config?.commandPath
  const script = config?.commandArgs?.[0]
  try {
    if (!Array.isArray(config.commandArgs) || !isAbsolute(node) || !isAbsolute(script) ||
        !/^node(?:\.exe)?$/i.test(basename(node))) return false
    accessSync(node, constants.X_OK)
    accessSync(script, constants.R_OK)
    return statSync(node).isFile() && statSync(script).isFile() && realpathSync(script) === realpathSync(proxyPath)
  } catch {
    return false
  }
}

function handleConfigureT3({ checkOnly }) {
  const settingsPath = getT3SettingsPath()
  const proxyPath = join(__dirname, 'deepseek-acp-mcp-proxy.mjs')
  const nodePath = process.execPath

  if (!existsSync(settingsPath)) {
    if (checkOnly) {
      console.error(`WARN    T3 Code settings not found (${settingsPath})`)
      return 2
    }
    mkdirSync(dirname(settingsPath), { recursive: true })
  }

  let data = {}
  if (existsSync(settingsPath)) {
    try {
      data = JSON.parse(readFileSync(settingsPath, 'utf8'))
    } catch {
      console.error(`FAIL    Cannot parse ${settingsPath}`)
      return 1
    }
  }

  const inst = data?.providerInstances?.acpRegistry_deepseek_harness
  const envEntries = Array.isArray(inst?.environment) ? inst.environment : []
  const instanceEnv = name => envEntries.find(e => e?.name === name)?.value
  const instanceHome = instanceEnv('DSH_HOME')
  const dshHome = nonempty(instanceHome) ? instanceHome : process.env.DSH_HOME || join(homedir(), '.dsh')

  if (checkOnly) {
    let status = 0
    if (inst?.enabled !== false && validProxyCommand(inst?.config, proxyPath)) {
      console.log(`OK      T3 Code settings points DeepSeek Harness to proxy (${settingsPath})`)
    } else {
      console.error(
        `WARN    T3 Code settings does not point acpRegistry_deepseek_harness to deepseek-acp-mcp-proxy.mjs (${settingsPath})`,
      )
      status = 2
    }

    // Check DSH credentials & T3 provider environment variable names (never log secret values)
    const hasCredKey = hasCredential(join(dshHome, '.credentials.yaml'))
    const envNames = envEntries.map(e => e?.name).filter(name => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    const hasT3Key = nonempty(instanceEnv('DEEPSEEK_API_KEY'))
    const hasProcessKey = nonempty(process.env.DEEPSEEK_API_KEY)

    if (envNames.length > 0) {
      console.log(`OK      T3 DeepSeek Harness env vars: ${envNames.join(', ')}`)
    }
    if (hasCredKey) {
      console.log('OK      DSH credentials has DEEPSEEK_API_KEY')
      if (hasT3Key) {
        console.log(
          'NOTE    Both DSH credentials and T3 env define DEEPSEEK_API_KEY (DSH 0.2 prefers .credentials.yaml)',
        )
      }
    } else if (hasT3Key || hasProcessKey) {
      console.log('OK      DEEPSEEK_API_KEY provided via environment')
    } else {
      console.error(
        `WARN    No DEEPSEEK_API_KEY found in DSH credentials or T3 settings environment — run 'deepseek-acp --setup' or set DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL in T3 Code UI`,
      )
      status = status || 2
    }

    // Pi (optional orchestrator / cross-driver fallback): disable Pi extensions, keep MCP, skills & context files
    const piInst = data?.providerInstances?.pi
    if (!piInst) {
      console.log(
        'NOTE    T3 Code has no Pi instance (optional Gemini orchestrator / cross-driver fallback); add Pi in T3 Code settings, then re-run with --configure-t3',
      )
    } else {
      const piTokens = splitArgs(piInst?.config?.launchArgs)
      const missing = PI_REQUIRED_FLAGS.filter((f) => !piTokens.includes(f))
      const obsolete = PI_OBSOLETE_FLAGS.filter((f) => piTokens.includes(f))
      if (missing.length === 0 && obsolete.length === 0) {
        console.log('OK      T3 Code Pi launchArgs (--no-extensions)')
      } else {
        const problems = []
        if (missing.length > 0) problems.push(`missing ${missing.join(' ')}`)
        if (obsolete.length > 0) problems.push(`remove obsolete ${obsolete.join(' ')}`)
        console.error(
          `WARN    T3 Code Pi launchArgs (${problems.join('; ')}) — re-run install with -ConfigureT3 / --configure-t3`,
        )
        status = status || 2
      }
    }
    return status
  }

  if (existsSync(settingsPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backup = `${settingsPath}.bak.${stamp}`
    copyFileSync(settingsPath, backup)
    console.log(`BACKUP  ${settingsPath} -> ${backup}`)
  }

  if (!data.providerInstances || typeof data.providerInstances !== 'object') {
    data.providerInstances = {}
  }
  const prev = data.providerInstances.acpRegistry_deepseek_harness || {}
  const prevEnv = Array.isArray(prev.environment) ? [...prev.environment] : []
  if (!prevEnv.some((e) => e?.name === 'DEEPSEEK_ACP_PROMPT_SUGGESTIONS')) {
    prevEnv.push({
      name: 'DEEPSEEK_ACP_PROMPT_SUGGESTIONS',
      value: 'false',
      sensitive: false,
    })
  }
  if (!prevEnv.some((e) => e?.name === 'DEEPSEEK_ACP_PROVIDER')) {
    const customProviders = readDshAcpCustomProviders(dshHome)
    if (customProviders.length === 1) {
      prevEnv.push({
        name: 'DEEPSEEK_ACP_PROVIDER',
        value: customProviders[0],
        sensitive: false,
      })
      console.log('SET     DEEPSEEK_ACP_PROVIDER from the DSH profile')
    } else if (customProviders.length > 1) {
      console.log(
        'NOTE    Multiple custom providers in the DSH profile. Set DEEPSEEK_ACP_PROVIDER manually if desired.',
      )
    }
  }
  data.providerInstances.acpRegistry_deepseek_harness = {
    ...prev,
    driver: prev.driver || 'acpRegistry',
    displayName: prev.displayName || 'DeepSeek Harness',
    enabled: true,
    environment: prevEnv,
    config: {
      ...(prev.config && typeof prev.config === 'object' ? prev.config : {}),
      commandPath: nodePath,
      commandArgs: [proxyPath],
      source: 'local',
    },
  }

  // Pi: keep any user-added launch args, drop obsolete --no-mcp/--no-skills/--no-context-files, ensure --no-extensions.
  const piPrev = data.providerInstances.pi
  if (piPrev || hasPiBinary()) {
    const prevPi = piPrev || {}
    const prevConfig = prevPi.config && typeof prevPi.config === 'object' ? prevPi.config : {}
    const tokens = splitArgs(prevConfig.launchArgs).filter((t) => !PI_OBSOLETE_FLAGS.includes(t))
    for (const flag of PI_REQUIRED_FLAGS) if (!tokens.includes(flag)) tokens.push(flag)
    data.providerInstances.pi = {
      ...prevPi,
      driver: prevPi.driver || 'pi',
      displayName: prevPi.displayName || 'Pi',
      enabled: prevPi.enabled ?? true,
      config: { ...prevConfig, launchArgs: tokens.join(' ') },
    }
    console.log('UPDATED T3 Code Pi launchArgs (--no-extensions)')
  } else {
    console.log('NOTE    pi CLI not found; skipped Pi launchArgs (install Pi, then re-run --configure-t3)')
  }

  writeFileSync(settingsPath, JSON.stringify(data, null, 2) + '\n', 'utf8')
  console.log(`UPDATED T3 Code DeepSeek Harness config (${settingsPath})`)
  return 0
}

async function main() {
  if (args.has('--check-mcp')) {
    process.exit(await handleCheckMcp())
  }
  if (args.has('--check-t3')) {
    process.exit(handleConfigureT3({ checkOnly: true }))
  }
  if (args.has('--configure-t3')) {
    process.exit(handleConfigureT3({ checkOnly: false }))
  }
  process.exit(handleCheckDeepseekAcp())
}

main().catch(() => {
  console.error('FAIL    Cannot complete t3-team setup. Check configuration and file permissions.')
  process.exitCode = 1
})
