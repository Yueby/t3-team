// Cross-platform helper called by install.ps1 / install.sh. Modes:
//   --check         verify deepseek-acp is installed and >= 0.14.0
//   --check-mcp     handshake the search MCPs from deepseek-mcp-servers.json
//   --check-t3      read-only check of the DeepSeek Harness proxy, Pi launch args, and Kimi model
//   --configure-t3  update T3 Code settings and add the missing Kimi model to Pi's models.json
//   --no-pi         skip Pi when checking or configuring T3 Code
import { randomUUID } from 'node:crypto'
import {
  accessSync, constants, existsSync, linkSync, mkdirSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, extname, isAbsolute, join, normalize } from 'node:path'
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

const PI_REQUIRED_FLAG = '--no-extensions'
const PI_OBSOLETE_FLAGS = ['--no-mcp', '--no-skills', '--no-context-files']
const PI_EXTENSION_FLAGS = ['-e', '--extension']
const PI_FFF_MODE = '--fff-mode'
const PI_FFF_PACKAGE = '@ff-labs/pi-fff'
const PI_VALUE_FLAGS = new Set([
  ...PI_EXTENSION_FLAGS, PI_FFF_MODE, '--agent-dir', '--api-key', '--append-system-prompt',
  '--exclude-tools', '-xt', '--model', '--models', '--name', '-n', '--prompt-template', '--provider',
  '--session-dir', '--skill', '--system-prompt', '--theme', '--thinking', '--tools', '-t', '--tui-mode',
  '--use-theme', '--export', '--fork', '--mode', '--session', '--session-id',
])
const PI_SEARCH_EXTENSIONS = [
  ['pi-web-access', 'dist/index.js'],
  ['@dreki-gg/pi-context7', 'extensions/context7/index.ts'],
  [PI_FFF_PACKAGE, 'src/index.ts'],
]
const KIMI_PROVIDER = 'kimi-api'
const KIMI_MODEL_ID = 'kimi-k3.2-flash'
const KIMI_MODEL = {
  id: KIMI_MODEL_ID,
  name: KIMI_MODEL_ID,
  api: 'openai-completions',
  compat: { supportsDeveloperRole: false, supportsReasoningEffort: true },
  input: ['text', 'image'],
  contextWindow: 1048576,
  maxTokens: 131072,
  reasoning: true,
  thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' },
}

function piLaunchOptions(value = '') {
  if (typeof value !== 'string') return null
  // Keep quoted/escaped values intact and treat everything after -- as positional.
  const parts = value.match(/(?:[^\s"'\\]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s'"]|\\)+|\s+/g) ?? []
  if (parts.join('') !== value) return null
  const tokens = parts.filter(part => part.trim())
  const decoded = tokens.map(token => token.replace(/"((?:[^"\\]|\\[\s\S])*)"|'([^']*)'|\\([\s'"])/g,
    (_, double, single, escaped) => double?.replace(/\\(["\\$\x60])/g, '$1') ?? single ?? escaped))
  const options = []
  let index = 0
  while (index < tokens.length && decoded[index] !== '--') {
    const equal = decoded[index].indexOf('=')
    const flag = equal < 0 ? decoded[index] : decoded[index].slice(0, equal)
    const raw = [tokens[index]]
    let argument
    if (PI_VALUE_FLAGS.has(flag)) {
      if (equal >= 0) {
        argument = decoded[index].slice(equal + 1)
      } else if (decoded[index + 1] !== undefined && decoded[index + 1] !== '--') {
        argument = decoded[index + 1]
        raw.push(tokens[++index])
      } else {
        return null
      }
    }
    options.push({ flag, argument, raw })
    index++
  }
  return { value, options, suffix: tokens.slice(index) }
}

const windows = process.platform === 'win32'
const piPath = path => windows ? path.replace(/\\/g, '/') : path
const piPathKey = path => windows ? piPath(normalize(path)).toLowerCase() : normalize(path)
const quotePiPath = path => /[\s"'\\]/.test(path) ? '"' + path.replace(/["\\]/g, '\\$&') + '"' : path

function accessibleFile(path, access) {
  try {
    accessSync(path, access)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function hasPiBinary(binaryPath, piEnv) {
  const binary = nonempty(binaryPath) ? binaryPath.trim() : 'pi'
  const extensions = windows && !extname(binary)
    ? (piEnv('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';')
    : ['']
  if (isAbsolute(binary)) return extensions.some(extension => accessibleFile(binary + extension, constants.X_OK))
  if (basename(binary) !== binary) return false
  const directories = (piEnv('PATH') || '').split(delimiter)
  return directories.some(dir => isAbsolute(dir) &&
    extensions.some(extension => accessibleFile(join(dir, binary + extension), constants.X_OK)))
}

function piLaunchArgs(launch, agentDir) {
  if (!launch) return null
  const { options, suffix, value } = launch
  const packages = PI_SEARCH_EXTENSIONS.map(([name, entry]) => {
    const installedSuffix = '/npm/node_modules/' + name + '/' + entry
    const path = agentDir && join(agentDir, installedSuffix.slice(1))
    return { name, installedSuffix, path, installed: path && accessibleFile(path, constants.R_OK) }
  })
  const matched = options.map(option => {
    const target = PI_EXTENSION_FLAGS.includes(option.flag) && option.argument
    const path = target && isAbsolute(target) ? piPathKey(target) : ''
    const pkg = target && packages.find(({ name, installedSuffix }) =>
      path.endsWith(installedSuffix) || target === 'npm:' + name || target.startsWith('npm:' + name + '@'))
    // Setup writes two-token -e entries using the Pi npm layout. Keep explicit --extension and npm: choices.
    const managed = pkg && path && option.flag === '-e' && option.raw.length === 2
    return { option, pkg, path, managed }
  })
  const selected = new Set(matched.filter(({ pkg, managed }) => pkg && !managed).map(({ pkg }) => pkg.name))
  const kept = []
  let removedFff = false
  for (const { option, pkg, path, managed } of matched) {
    if (PI_OBSOLETE_FLAGS.includes(option.flag) && !option.raw[0].includes('=')) continue
    if (pkg) {
      if (managed && agentDir && (!pkg.installed || path !== piPathKey(pkg.path) || selected.has(pkg.name))) {
        removedFff ||= pkg.name === PI_FFF_PACKAGE
        continue
      }
      selected.add(pkg.name)
    }
    kept.push(option)
  }
  const pending = packages.filter(pkg => pkg.installed && !selected.has(pkg.name))
  const fff = selected.has(PI_FFF_PACKAGE) || pending.some(pkg => pkg.name === PI_FFF_PACKAGE)
  const updated = kept.filter(({ flag, raw }) => fff || !removedFff || flag !== PI_FFF_MODE ||
    raw[0] !== PI_FFF_MODE || raw[1] !== 'tools-only')
  const added = []
  if (!updated.some(({ flag, raw }) => [PI_REQUIRED_FLAG, '-ne'].includes(flag) && !raw[0].includes('='))) {
    added.push(PI_REQUIRED_FLAG)
  }
  for (const pkg of pending) added.push('-e', quotePiPath(piPath(pkg.path)))
  if (fff && !updated.some(({ flag }) => flag === PI_FFF_MODE)) added.push(PI_FFF_MODE, 'tools-only')
  const changed = added.length > 0 || updated.length !== options.length
  return { value: changed ? [...updated.flatMap(({ raw }) => raw), ...added, ...suffix].join(' ') : value, changed }
}

function getPiSetup(piInst) {
  if (args.has('--no-pi')) {
    console.log('NOTE    Pi setup and checks skipped (--no-pi)')
    return null
  }
  if (piInst?.enabled === false) {
    console.log('NOTE    Pi setup and checks skipped (disabled in T3 Code)')
    return null
  }
  const env = Array.isArray(piInst?.environment) ? piInst.environment : []
  const piEnv = name => {
    const entry = env.findLast(entry => typeof entry?.name === 'string' &&
      (windows ? entry.name.toUpperCase() : entry.name) === name)
    return typeof entry?.value === 'string' ? entry.value : process.env[name]
  }
  if (!hasPiBinary(piInst?.config?.binaryPath, piEnv)) {
    console.log('NOTE    Pi setup and checks skipped (Pi CLI not found)')
    return null
  }
  const config = piInst?.config
  const valid = (piInst === undefined || isObject(piInst)) && (config === undefined || isObject(config))
  const options = valid ? piLaunchOptions(config?.launchArgs) : null
  const home = piEnv(windows ? 'USERPROFILE' : 'HOME') || homedir()
  const dir = options?.options.findLast(({ flag }) => flag === '--agent-dir')?.argument ||
    piEnv('PI_CODING_AGENT_DIR') || join(home, '.pi', 'agent')
  const expanded = typeof dir === 'string' && /^~(?:[\\/]|$)/.test(dir) ? join(home, dir.slice(2)) : dir
  const agentDir = typeof expanded === 'string' && isAbsolute(expanded) ? expanded : null
  return { agentDir, piEnv, launch: piLaunchArgs(options, agentDir) }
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

function explicitKimiBaseUrl(value) {
  if (!nonempty(value)) return null
  try {
    const url = new URL(value.trim())
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) {
      return value.trim()
    }
  } catch {}
  return null
}

function handlePiKimi({ agentDir, piEnv }, checkOnly) {
  const warn = message => {
    console.error('WARN    Pi Kimi ' + message)
    return 2
  }
  if (!agentDir) {
    return warn('requires an absolute Pi agent directory for installer setup. Check PI_CODING_AGENT_DIR and --agent-dir.')
  }
  const path = join(agentDir, 'models.json')

  let config
  try {
    config = readConfig(path)
    const providers = config.data.providers
    if (providers !== undefined && (!isObject(providers) || Object.values(providers).some(provider =>
      !isObject(provider) || (provider.models !== undefined &&
        (!Array.isArray(provider.models) || provider.models.some(model => !isObject(model) || !nonempty(model.id))))))) {
      throw new Error('Invalid model configuration')
    }
  } catch {
    return warn('could not read models.json. Fix its JSON or permissions, then rerun setup.')
  }
  const { original, data } = config
  const providers = data.providers ?? {}
  const matches = Object.entries(providers)
    .map(([id, provider]) => ({ id, provider, model: provider.models?.find(entry => entry.id === KIMI_MODEL_ID) }))
    .filter(entry => entry.model)
  const override = process.env.T3_TEAM_KIMI_PROVIDER
  let selected
  if (override !== undefined) {
    selected = matches.find(entry => entry.id === override)
    if (!selected) {
      return warn(`T3_TEAM_KIMI_PROVIDER must name an existing provider with model ${KIMI_MODEL_ID} in models.json.`)
    }
  } else {
    selected = matches.find(entry => entry.id === KIMI_PROVIDER)
    if (!selected && matches.length > 1) {
      return warn(`model ${KIMI_MODEL_ID} matches multiple providers in models.json. Set T3_TEAM_KIMI_PROVIDER to the desired provider ID and rerun.`)
    }
    selected ??= matches[0]
  }
  const modelRef = `${selected?.id ?? KIMI_PROVIDER}/${KIMI_MODEL_ID}`
  let provider = selected?.provider
  let model = selected?.model

  if (!model) {
    if (Object.hasOwn(providers, KIMI_PROVIDER)) provider = providers[KIMI_PROVIDER]
    const baseUrl = provider?.baseUrl ?? explicitKimiBaseUrl(process.env.KIMI_BASE_URL)
    if (!provider && !baseUrl) {
      return warn('needs KIMI_BASE_URL set to your OpenAI-compatible HTTP(S) base URL before running with -ConfigureT3 / --configure-t3.')
    }
    if (provider && !nonempty(provider.baseUrl)) {
      return warn('needs a valid baseUrl in the existing kimi-api provider in models.json.')
    }
    if (checkOnly) return warn(`model ${modelRef} is missing. Rerun with -ConfigureT3 / --configure-t3.`)

    provider ??= { baseUrl, api: KIMI_MODEL.api, apiKey: '$KIMI_API_KEY' }
    model = KIMI_MODEL
    const updated = {
      ...data,
      providers: { ...providers, [KIMI_PROVIDER]: { ...provider, models: [...(provider.models ?? []), model] } },
    }
    try {
      writeConfig(path, original, updated, `Pi models.json (${modelRef})`)
    } catch {
      return warn('could not update models.json. Check file permissions and rerun setup.')
    }
  }

  if (!nonempty(model.baseUrl ?? provider.baseUrl) || !nonempty(model.api ?? provider.api)) {
    return warn(`model ${modelRef} needs an API and base URL in models.json.`)
  }
  if (model.reasoning !== true || model.thinkingLevelMap?.low === null) {
    return warn(`model ${modelRef} must support thinking: low. Review reasoning and thinkingLevelMap in models.json.`)
  }
  const apiKey = model.apiKey ?? provider.apiKey
  const reference = typeof apiKey === 'string' && apiKey.match(/^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/)
  const keyName = reference && (reference[1] ?? reference[2])
  if (keyName && !nonempty(piEnv(keyName))) {
    return warn(`model ${modelRef} API key environment variable ${keyName} is missing. Set it in Pi’s T3 Code Environment or the environment that launches T3 Code.`)
  }
  console.log(`OK      Pi Kimi model ${modelRef}`)
  return 0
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

  let settings
  try {
    settings = readConfig(settingsPath)
    if (settings.data.providerInstances !== undefined && !isObject(settings.data.providerInstances)) throw new Error()
  } catch {
    console.error(`FAIL    Cannot read T3 Code settings (${settingsPath})`)
    return 1
  }
  const { original, data } = settings
  if (checkOnly && original === null) {
    console.error(`WARN    T3 Code settings not found (${settingsPath})`)
    return 2
  }

  const piInst = data.providerInstances?.pi
  const piSetup = getPiSetup(piInst)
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

    if (piSetup) {
      const { launch } = piSetup
      if (launch && !launch.changed) {
        console.log('OK      T3 Code Pi launchArgs (--no-extensions and installed search plugins)')
      } else {
        console.error(
          'WARN    Check the Pi launch args in T3 Code. Rerun with -ConfigureT3 / --configure-t3 to configure --no-extensions and installed search plugins.',
        )
        status = 2
      }
      const kimiStatus = handlePiKimi(piSetup, true)
      return status || kimiStatus
    }
    return status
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

  if (piSetup) {
    const prevPi = piInst ?? {}
    const { launch } = piSetup
    if (launch) {
      data.providerInstances.pi = {
        ...prevPi,
        driver: prevPi.driver || 'pi',
        displayName: prevPi.displayName || 'Pi',
        enabled: prevPi.enabled ?? true,
        config: { ...prevPi.config, launchArgs: launch.value },
      }
      console.log('OK      T3 Code Pi launchArgs (--no-extensions and installed search plugins)')
    } else {
      console.error('WARN    Could not update Pi launch args. Check Pi settings in T3 Code and rerun setup.')
    }
  }

  writeConfig(settingsPath, original, data, `T3 Code provider settings (${settingsPath})`)
  if (piSetup) handlePiKimi(piSetup, false)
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
