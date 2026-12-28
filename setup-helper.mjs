// Cross-platform helper called by install.ps1 / install.sh. Modes:
//   --check         verify deepseek-acp is installed and >= 0.14.0
//   --check-mcp         handshake optional MCPs from deepseek-mcp-servers.json and local overrides
//   --check-free-search  verify the installed dsh-free-search version and stdio entry point
//   --check-t3          read-only check of the DeepSeek Harness proxy and credentials
//   --configure-t3      configure the DeepSeek Harness provider in T3 Code
import { randomUUID } from 'node:crypto'
import {
  accessSync, constants, existsSync, linkSync, mkdirSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  FREE_SEARCH_REPAIR, FREE_SEARCH_VERSION, hasFreeSearch, loadExtraMcpServers, resolveDeepseekAcpBin,
} from './deepseek-acp-mcp-proxy.mjs'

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

function searchEnvironment() {
  const { data } = readConfig(getT3SettingsPath())
  const entries = data.providerInstances?.acpRegistry_deepseek_harness?.environment ?? []
  const keys = ['DEEPSEEK_DISABLE_MCP', 'DEEPSEEK_MCP_SERVERS_FILE', 'DEEPSEEK_MCP_SERVERS_LOCAL_FILE']
  return Object.fromEntries(keys.map(key => [key, entries.find(e => e?.name === key)?.value ?? process.env[key]]))
}

async function handleCheckMcp() {
  let servers
  try {
    servers = loadExtraMcpServers({ strict: true, env: searchEnvironment() })
  } catch {
    console.error('FAIL    Missing or invalid MCP configuration. Check the base and local JSON arrays.')
    return 1
  }
  if (servers.length === 0) {
    console.log('NOTE    No optional MCP servers configured')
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

function handleCheckFreeSearch() {
  if (!hasFreeSearch()) {
    if (!args.has('--quiet')) {
      console.error(`FAIL    Missing or incomplete dsh-free-search@${FREE_SEARCH_VERSION} in .runtime. ${FREE_SEARCH_REPAIR}`)
    }
    return 1
  }
  if (!args.has('--quiet')) {
    console.log(`OK      dsh-free-search@${FREE_SEARCH_VERSION} stdio entry bin/mcp.js verified (offline)`)
  }
  return 0
}

function getT3SettingsPath() {
  return join(homedir(), '.t3', 'userdata', 'settings.json')
}

function readConfig(path) {
  let original
  try {
    original = readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return { original: null, data: {} }
    throw error
  }
  const data = JSON.parse(original.replace(/^\uFEFF/, ''))
  if (!isObject(data)) throw new Error('Expected a JSON object')
  return { original, data }
}

function writeConfig(path, original, data, label) {
  if (original !== null) {
    if (JSON.stringify(JSON.parse(original.replace(/^\uFEFF/, ''))) === JSON.stringify(data)) return
    path = realpathSync(path)
  }
  mkdirSync(dirname(path), { recursive: true })
  const suffix = new Date().toISOString().replace(/[:.]/g, '-') + '.' + randomUUID()
  const tmp = path + '.tmp.' + suffix
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    if (original === null) {
      linkSync(tmp, path)
    } else {
      if (readFileSync(path, 'utf8') !== original) throw new Error('Config changed during setup')
      writeFileSync(path + '.bak.' + suffix, original, { flag: 'wx', mode: 0o600 })
      renameSync(tmp, path)
      console.log('BACKUP  ' + label)
    }
    console.log('UPDATED ' + label)
  } finally {
    rmSync(tmp, { force: true })
  }
}

function readDshAcpProviderDocument(dshHome) {
  try {
    const source = readFileSync(join(dshHome, 'deepseek-acp', 'settings.yaml'), 'utf8').replace(/^\uFEFF/, '')
    return { source, legacy: false }
  } catch (error) {
    if (error.code !== 'ENOENT') return null
  }
  for (const name of ['settings.yaml', 'settings.yaml.imported']) {
    try {
      const source = readFileSync(join(dshHome, name), 'utf8').replace(/^\uFEFF/, '')
      if (/^(['"]?)llm-pi-ai\1[ \t]*:/m.test(source)) return { source, legacy: true }
    } catch {}
  }
  return null
}

// Read the ordinary block mappings and model IDs under ACP's provider settings.
// Catalog defaults and other YAML forms can only be confirmed from ACP itself.
function readDshAcpCustomProviders(dshHome) {
  const document = readDshAcpProviderDocument(dshHome)
  if (!document) return []
  try {
    const lines = document.source.split(/\r?\n/)
    const providers = []
    let inAdapter = false
    let providersIndent = -1
    let providerIndent = -1
    let provider
    let fieldsIndent = -1
    let modelIndent = -1
    let modelItemIndent = -1
    for (const raw of lines) {
      const trimmed = raw.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const indent = raw.length - raw.trimStart().length
      if (indent === 0) {
        inAdapter = /^(['"]?)llm-pi-ai\1\s*:\s*(?:#.*)?$/.test(trimmed)
        providersIndent = -1
        providerIndent = -1
        continue
      }
      if (!inAdapter) continue
      if (/^(['"]?)providers\1\s*:\s*(?:#.*)?$/.test(trimmed) && providersIndent === -1) {
        providersIndent = indent
        continue
      }
      if (providersIndent === -1) continue
      if (indent <= providersIndent) {
        providersIndent = -1
        providerIndent = -1
        continue
      }
      if (providerIndent === -1) providerIndent = indent
      if (indent === providerIndent) {
        const name = trimmed.match(/^(['"]?)([A-Za-z0-9_.-]+)\1\s*:/)?.[2]
        provider = name ? { name, models: [] } : undefined
        if (provider) providers.push(provider)
        fieldsIndent = -1
        modelIndent = -1
        modelItemIndent = -1
        continue
      }
      if (!provider) continue
      if (modelIndent !== -1) {
        if (trimmed.startsWith('- ')) {
          if (modelItemIndent === -1) modelItemIndent = indent
          if (indent === modelItemIndent) {
            const model = trimmed.match(/^-\s+(['"]?)id\1\s*:\s*(['"]?)([\w.-]+)\2\s*(?:#.*)?$/)?.[3]
            if (model) provider.models.push(model)
          }
          continue
        }
        if (indent > modelIndent) continue
        modelIndent = -1
      }
      if (fieldsIndent === -1) fieldsIndent = indent
      if (indent !== fieldsIndent) continue
      if (/^(['"]?)models\1\s*:\s*(?:#.*)?$/.test(trimmed)) modelIndent = indent
      const apiKeyEnv = trimmed.match(/^(['"]?)apiKeyEnv\1\s*:\s*(['"]?)([A-Za-z_][\w]*)\2\s*(?:#.*)?$/)?.[3]
      if (apiKeyEnv) provider.apiKeyEnv = apiKeyEnv
    }
    if (!document.legacy) return providers
    const oldAzure = 'azure-openai-responses'
    if (providers.some(provider => provider.name === 'azure')) {
      return providers.filter(provider => provider.name !== oldAzure)
    }
    const renamed = providers.find(provider => provider.name === oldAzure)
    if (renamed) renamed.name = 'azure'
    return providers
  } catch {
    return []
  }
}

function hasCredential(file, key) {
  try {
    const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    const refs = raw.match(/^refs:[ \t]*(?:#.*)?\r?\n((?:^[ \t]+.*(?:\r?\n|$))*)/m)?.[1]
    const map = refs?.replace(/^[ \t]+/gm, '') ?? raw
    const value = map.match(new RegExp(`^(['"]?)${key}\\1[ \\t]*:([^\\r\\n]*)`, 'm'))?.[2]?.trim()
    if (!value) return false
    if (/^['"]/.test(value)) {
      const quoted = value.match(/^(['"])(.*?)\1\s*(?:#.*)?$/)
      return nonempty(quoted?.[2])
    }
    const plain = value.replace(/(^|\s)#.*$/, '').trim()
    return Boolean(plain) && !/^(?:null|~|\[\]|\{\})$/i.test(plain)
  } catch {
    return false
  }
}

function reportDshOptionalModels(providers) {
  const models = new Set(providers.flatMap(provider => provider.models))
  const optional = [
    ['Kimi', ['kimi-k3.2-flash']],
    ['Gemini', ['gemini-helium', 'gemini-4-neon', 'gemini-4-carbon']],
  ]
  for (const [family, ids] of optional) {
    const found = ids.filter(id => models.has(id))
    if (found.length) {
      console.log(`NOTE    DSH settings declare ${found.join(', ')}. Verify the qualified IDs and reasoning in the live T3 Code model catalog.`)
    } else {
      console.log(`NOTE    No optional ${family} model detected in DSH settings. Check the live T3 Code model catalog if you use it.`)
    }
  }
}

function checkDshCredentials(dshHome, providers, effectiveEnv) {
  const selected = effectiveEnv('DEEPSEEK_ACP_PROVIDER')
  const provider = providers.find(entry => entry.name === selected)
  const custom = nonempty(selected) && selected !== 'deepseek-official'
  if (custom && !provider) {
    console.error('WARN    The selected DSH provider could not be verified in the active profile. Check DEEPSEEK_ACP_PROVIDER and the live T3 Code model catalog.')
    return 2
  }
  if (custom && !provider.apiKeyEnv) {
    console.log('NOTE    Verify the selected DSH provider and its credentials in T3 Code.')
    return 0
  }

  const key = custom ? provider.apiKeyEnv : 'DEEPSEEK_API_KEY'
  if (hasCredential(join(dshHome, '.credentials.yaml'), key)) {
    console.log(`OK      DSH credential file has ${key}`)
    return 0
  }
  if (nonempty(effectiveEnv(key))) {
    console.log(`OK      ${key} provided via environment`)
    return 0
  }
  // The ACP launcher supplies the process environment only. DSH CLI dotenv files
  // do not establish that the T3 provider can resolve this credential.
  console.error(custom
    ? `WARN    Missing ${key} for the selected DSH provider. Supply it through DSH credentials or the DeepSeek Harness environment in T3 Code.`
    : "WARN    No DEEPSEEK_API_KEY found. Run 'deepseek-acp --setup' or set DEEPSEEK_API_KEY in the DeepSeek Harness environment in T3 Code.")
  return 2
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

  let settings
  try {
    settings = readConfig(settingsPath)
    if (settings.data.providerInstances !== undefined && !isObject(settings.data.providerInstances)) throw new Error()
  } catch {
    console.error(`FAIL    Cannot read T3 Code settings (${settingsPath}). Check JSON syntax and file permissions, then rerun setup.`)
    return 1
  }
  const { original, data } = settings
  if (checkOnly && original === null) {
    console.error(`WARN    T3 Code settings not found (${settingsPath}). Run setup with -ConfigureT3 or --configure-t3.`)
    return 2
  }

  const inst = data?.providerInstances?.acpRegistry_deepseek_harness
  const envEntries = Array.isArray(inst?.environment) ? inst.environment : []
  const instanceEnv = name => envEntries.find(e => e?.name === name)?.value
  const effectiveEnv = name => instanceEnv(name) ?? process.env[name]
  const profileHome = effectiveEnv('DSH_HOME')
  const dshHome = nonempty(profileHome)
    ? profileHome.trim().replace(/^~(?=$|[/\\])/, () => homedir())
    : join(homedir(), '.dsh')
  const customProviders = readDshAcpCustomProviders(dshHome)

  if (checkOnly) {
    let status = 0
    if (inst?.enabled !== false && validProxyCommand(inst?.config, proxyPath)) {
      console.log(`OK      T3 Code settings points DeepSeek Harness to proxy (${settingsPath})`)
    } else {
      console.error(
        `WARN    Enable the DeepSeek Harness proxy in T3 Code (${settingsPath}). Run setup with -ConfigureT3 or --configure-t3.`,
      )
      status = 2
    }

    const credentialsStatus = checkDshCredentials(dshHome, customProviders, effectiveEnv)
    reportDshOptionalModels(customProviders)
    return status || credentialsStatus
  }

  data.providerInstances ??= {}
  const prev = data.providerInstances.acpRegistry_deepseek_harness || {}
  const prevEnv = Array.isArray(prev.environment) ? [...prev.environment] : []
  if (!prevEnv.some((e) => e?.name === 'DEEPSEEK_ACP_PROMPT_SUGGESTIONS')) {
    prevEnv.push({
      name: 'DEEPSEEK_ACP_PROMPT_SUGGESTIONS',
      value: 'false',
      sensitive: false,
    })
  }
  if (!prevEnv.some((e) => e?.name === 'DEEPSEEK_ACP_PROVIDER') && !nonempty(effectiveEnv('DEEPSEEK_ACP_PROVIDER'))) {
    if (customProviders.length === 1) {
      prevEnv.push({
        name: 'DEEPSEEK_ACP_PROVIDER',
        value: customProviders[0].name,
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

  writeConfig(settingsPath, original, data, `T3 Code provider settings (${settingsPath})`)
  return 0
}

async function main() {
  if (args.has('--check-mcp')) {
    process.exit(await handleCheckMcp())
  }
  if (args.has('--check-free-search')) {
    process.exit(handleCheckFreeSearch())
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
