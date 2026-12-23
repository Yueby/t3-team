// Cross-platform helper called by install.ps1 / install.sh. Modes:
//   --check         verify deepseek-acp is installed and >= 0.14.0
//   --check-mcp     handshake the search MCPs from deepseek-mcp-servers.json
//   --check-t3      read-only check of T3 Code settings.json (DeepSeek Harness proxy, Pi launchArgs)
//   --configure-t3  write those T3 Code settings (backs up settings.json first)
// It edits only T3 Code's settings.json; it never modifies deepseek-acp or Pi itself.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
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
  } catch (err) {
    console.error(`FAIL    deepseek-acp not found: ${err?.message ?? err}`)
    return 1
  }

  const pkgPath = join(dirname(binPath), '..', 'package.json')
  if (!existsSync(pkgPath)) {
    console.log(`WARN    deepseek-acp found (${binPath}), but package.json missing`)
    return 0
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
  } catch (err) {
    console.error(`WARN    cannot read ${pkgPath}: ${err?.message ?? err}`)
    return 2
  }
}

async function handleCheckMcp() {
  const servers = loadExtraMcpServers()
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
      if (server.type !== 'http' || !server.url) {
        console.log(`OK      MCP ${server.name} (stdio: ${server.command})`)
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
        const ms = Date.now() - t0
        await res.body?.cancel?.()
        if (res.status >= 200 && res.status < 500) {
          console.log(`OK      MCP ${server.name} handshake HTTP ${res.status} (${ms}ms) -> ${server.url}`)
        } else {
          failures += 1
          console.error(
            `FAIL    MCP ${server.name} returned HTTP ${res.status} (${ms}ms) -> ${server.url}`,
          )
        }
      } catch (err) {
        failures += 1
        console.error(
          `FAIL    MCP ${server.name} unreachable (${err?.name ?? 'Error'}: ${err?.message ?? err}) -> ${server.url}`,
        )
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
function readDshAcpCustomProviders() {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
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
    } catch (err) {
      console.error(`FAIL    Cannot parse ${settingsPath}: ${err?.message ?? err}`)
      return 1
    }
  }

  const inst = data?.providerInstances?.acpRegistry_deepseek_harness
  const currentArgs = Array.isArray(inst?.config?.commandArgs) ? inst.config.commandArgs : []
  const isConfigured =
    inst?.enabled !== false &&
    currentArgs.some((a) => typeof a === 'string' && a.endsWith('deepseek-acp-mcp-proxy.mjs'))

  if (checkOnly) {
    let status = 0
    if (isConfigured) {
      console.log(`OK      T3 Code settings points DeepSeek Harness to proxy (${settingsPath})`)
    } else {
      console.error(
        `WARN    T3 Code settings does not point acpRegistry_deepseek_harness to deepseek-acp-mcp-proxy.mjs (${settingsPath})`,
      )
      status = 2
    }

    // Check DSH credentials & T3 provider environment variable names (never log secret values)
    const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
    const credPath = join(dshHome, '.credentials.yaml')
    const hasCredKey =
      existsSync(credPath) && /^\s*DEEPSEEK_API_KEY\s*:/m.test(readFileSync(credPath, 'utf8'))
    const envEntries = Array.isArray(inst?.environment) ? inst.environment : []
    const envNames = envEntries.map((e) => e?.name).filter(Boolean)
    const hasT3Key = envNames.includes('DEEPSEEK_API_KEY')
    const hasProcessKey = Boolean(process.env.DEEPSEEK_API_KEY)

    if (envNames.length > 0) {
      console.log(`OK      T3 DeepSeek Harness env vars: ${envNames.join(', ')}`)
    }
    if (hasCredKey) {
      console.log(`OK      DSH credentials has DEEPSEEK_API_KEY (${credPath})`)
      if (hasT3Key) {
        console.log(
          `NOTE    Both ${credPath} and T3 env define DEEPSEEK_API_KEY (DSH 0.2 prefers .credentials.yaml)`,
        )
      }
    } else if (hasT3Key || hasProcessKey) {
      console.log('OK      DEEPSEEK_API_KEY provided via environment')
    } else {
      console.error(
        `WARN    No DEEPSEEK_API_KEY found in ${credPath} or T3 settings environment — run 'deepseek-acp --setup' or set DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL in T3 Code UI`,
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
        console.log(`OK      T3 Code Pi launchArgs (${piTokens.join(' ')})`)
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
    const customProviders = readDshAcpCustomProviders()
    if (customProviders.length === 1) {
      prevEnv.push({
        name: 'DEEPSEEK_ACP_PROVIDER',
        value: customProviders[0],
        sensitive: false,
      })
      console.log(`SET     DEEPSEEK_ACP_PROVIDER=${customProviders[0]} (from ~/.dsh/deepseek-acp/settings.yaml)`)
    } else if (customProviders.length > 1) {
      console.log(
        `NOTE    Multiple custom providers in ~/.dsh/deepseek-acp/settings.yaml (${customProviders.join(', ')}); set DEEPSEEK_ACP_PROVIDER manually if desired`,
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
    console.log(`UPDATED T3 Code Pi launchArgs: ${tokens.join(' ')}`)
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

main()
