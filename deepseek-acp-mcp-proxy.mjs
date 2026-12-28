import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { constants } from 'node:os'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

export function resolveDeepseekAcpBin() {
  if (process.env.DEEPSEEK_ACP_BIN) return process.env.DEEPSEEK_ACP_BIN
  const execDir = dirname(process.execPath)
  let realExecDir = execDir
  try {
    realExecDir = dirname(realpathSync(process.execPath))
  } catch {
    // ignore realpath failures
  }

  const relBin = join('deepseek-acp', 'lib', 'bin.js')
  const candidates = [
    join(execDir, 'node_modules', relBin),
    join(realExecDir, 'node_modules', relBin),
    process.env.APPDATA ? join(process.env.APPDATA, 'npm', 'node_modules', relBin) : null,
    join(execDir, '..', 'lib', 'node_modules', relBin),
    process.env.NPM_CONFIG_PREFIX ? join(process.env.NPM_CONFIG_PREFIX, 'node_modules', relBin) : null,
    process.env.NPM_CONFIG_PREFIX
      ? join(process.env.NPM_CONFIG_PREFIX, 'lib', 'node_modules', relBin)
      : null,
    process.env.VOLTA_HOME
      ? join(process.env.VOLTA_HOME, 'tools', 'image', 'packages', 'deepseek-acp', 'node_modules', relBin)
      : null,
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }

  // Fallback for nvm / fnm / mise / custom npm global prefix
  try {
    const globalRoot = execFileSync('npm', ['root', '-g'], {
      encoding: 'utf8',
      timeout: 5000,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (globalRoot) {
      const fromNpm = join(globalRoot, relBin)
      if (existsSync(fromNpm)) return fromNpm
      candidates.push(fromNpm)
    }
  } catch {
    // ignore npm root fallback failures
  }

  throw new Error(
    `Unable to locate deepseek-acp/lib/bin.js (checked: ${candidates.join(', ')}). Set DEEPSEEK_ACP_BIN to override.`,
  )
}

export const FREE_SEARCH_VERSION = '1.7.0'
const FREE_SEARCH_DIR = join(__dirname, '.runtime', 'node_modules', 'dsh-free-search')
const FREE_SEARCH_BIN = join(FREE_SEARCH_DIR, 'bin', 'mcp.js')
export const FREE_SEARCH_REPAIR = 'Rerun install.sh without --skip-install or install.ps1 without -SkipInstall.'

export function hasFreeSearch() {
  try {
    const pkg = JSON.parse(readFileSync(join(FREE_SEARCH_DIR, 'package.json'), 'utf8'))
    return pkg.name === 'dsh-free-search' && pkg.version === FREE_SEARCH_VERSION &&
      pkg.bin?.['dsh-free-search-mcp'] === 'bin/mcp.js' && statSync(FREE_SEARCH_BIN).isFile() &&
      ['mcp_engines.js', 'mcp_server.js'].every(file => statSync(join(FREE_SEARCH_DIR, 'lib', file)).isFile())
  } catch {
    return false
  }
}

function freeSearchServer() {
  const args = ['--permission', `--allow-fs-read=${FREE_SEARCH_DIR}`]
  if (process.allowedNodeEnvironmentFlags.has('--allow-net')) args.push('--allow-net')
  const env = [
    { name: 'DEEPSEEK_TOOLS_API_KEY', value: '' },
    { name: 'DEEPSEEK_API_KEY', value: '' },
    { name: 'DEEPSEEK_FETCH_API_KEY', value: '' },
    { name: 'MCP_DEEPSEEK_FETCH_URL', value: '' },
    { name: 'MCP_SEARCH_ENGINE', value: 'auto' },
    { name: 'MCP_BROWSER_FETCH', value: 'false' },
  ]
  return { name: 'free_search', command: process.execPath, args: [...args, FREE_SEARCH_BIN], env }
}

const SESSION_METHODS = new Set(['session/new', 'session/load', 'session/resume', 'session/fork'])

function readMcpArray(filePath, { required, label, warn }) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (!Array.isArray(parsed)) throw new Error()
    return parsed
  } catch (error) {
    if (!required && error.code === 'ENOENT') return []
    // JSON parse errors can contain excerpts of headers and credentials.
    warn(`Missing or invalid ${label} MCP config (expected a JSON array)`)
    return []
  }
}

function warnProxy(message) {
  process.stderr.write(`[deepseek-acp-mcp-proxy] ${message}\n`)
}

function nonempty(value) {
  return typeof value === 'string' && Boolean(value.trim())
}

function validPairs(pairs) {
  return pairs === undefined || (Array.isArray(pairs) && pairs.every(pair =>
    nonempty(pair?.name) && typeof pair.value === 'string'))
}

function validMcpTransport(server) {
  if (server.type === 'http') {
    return nonempty(server.url) && /^https?:\/\//i.test(server.url) &&
      URL.canParse(server.url) && validPairs(server.headers)
  }
  return (server.type === undefined || server.type === 'stdio') && !('url' in server) && nonempty(server.command) &&
    (server.args === undefined || (Array.isArray(server.args) &&
      server.args.every(arg => typeof arg === 'string'))) && validPairs(server.env)
}

export function loadExtraMcpServers({ strict = false, env = process.env } = {}) {
  let valid = true
  function warn(message) {
    if (strict) throw new Error(message)
    valid = false
    warnProxy(message)
  }
  const baseFile = env.DEEPSEEK_MCP_SERVERS_FILE || join(__dirname, 'deepseek-mcp-servers.json')
  const localFile = env.DEEPSEEK_MCP_SERVERS_LOCAL_FILE || join(__dirname, 'deepseek-mcp-servers.local.json')
  const base = readMcpArray(baseFile, { required: true, label: 'base', warn })
  const local = readMcpArray(localFile, {
    required: Boolean(env.DEEPSEEK_MCP_SERVERS_LOCAL_FILE), label: 'local', warn,
  })
  const disabledByEnv = new Set(
    (env.DEEPSEEK_DISABLE_MCP || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )

  const byName = new Map()
  for (const server of [...base, ...local]) {
    if (!nonempty(server?.name)) {
      warn('MCP entry missing a name')
      continue
    }
    byName.set(server.name, server)
  }

  const active = []
  for (const server of byName.values()) {
    if (server.disabled === true || disabledByEnv.has(server.name)) continue
    if ((server.disabled !== undefined && typeof server.disabled !== 'boolean') || !validMcpTransport(server)) {
      warn('Invalid MCP server entry')
      continue
    }
    const { disabled: _ignored, ...clean } = server
    // ACP represents stdio without a type discriminator and requires both arrays.
    if (clean.type === 'http') {
      clean.headers ??= []
    } else {
      delete clean.type
      clean.args ??= []
      clean.env ??= []
    }
    active.push(clean)
  }
  const builtInDisabled = ['free_search', 'exa', 'tavily'].some(name =>
    disabledByEnv.has(name) || byName.get(name)?.disabled === true)
  if (valid && !env.DEEPSEEK_MCP_SERVERS_FILE && !byName.has('free_search') && !builtInDisabled) {
    if (hasFreeSearch()) active.unshift(freeSearchServer())
    else if (!strict) warnProxy(`Missing or incomplete dsh-free-search@${FREE_SEARCH_VERSION}. ${FREE_SEARCH_REPAIR}`)
  }
  return active
}

function rewriteClientLine(line, extra) {
  if (extra.length === 0 || !line.trim()) return line
  try {
    const msg = JSON.parse(line)
    if (
      msg &&
      typeof msg === 'object' &&
      SESSION_METHODS.has(msg.method) &&
      msg.params &&
      typeof msg.params === 'object'
    ) {
      const existing = Array.isArray(msg.params.mcpServers) ? msg.params.mcpServers : []
      const seen = new Set(existing.map((s) => s?.name).filter(Boolean))
      const merged = [...existing]
      for (const server of extra) {
        if (!seen.has(server.name)) {
          merged.push(server)
        }
      }
      if (merged.length > existing.length) {
        msg.params.mcpServers = merged
        return JSON.stringify(msg)
      }
    }
  } catch {
    // pass through non-JSON lines unchanged
  }
  return line
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  const DEEPSEEK_ACP_BIN = resolveDeepseekAcpBin()
  const extra = loadExtraMcpServers()
  const child = spawn(process.execPath, [DEEPSEEK_ACP_BIN, ...process.argv.slice(2)], {
    stdio: ['pipe', 'inherit', 'inherit'],
  })

  child.on('error', () => {
    process.stderr.write('[deepseek-acp-mcp-proxy] Failed to spawn deepseek-acp\n')
    process.exit(1)
  })

  // Child may exit before we finish writing (EPIPE); the 'exit' handler reports the real status.
  child.stdin.on('error', () => {})

  let inBuf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    inBuf += chunk
    const lines = inBuf.split('\n')
    inBuf = lines.pop() ?? ''
    for (const line of lines) {
      const cleaned = line.endsWith('\r') ? line.slice(0, -1) : line
      child.stdin.write(rewriteClientLine(cleaned, extra) + '\n')
    }
  })
  process.stdin.on('end', () => {
    if (inBuf.length > 0) {
      child.stdin.write(rewriteClientLine(inBuf, extra) + '\n')
      inBuf = ''
    }
    child.stdin.end()
  })

  child.on('exit', (code, signal) => {
    // Re-signalling ourselves would re-enter the forwarding handler with stdin still open.
    process.exit(signal ? 128 + (constants.signals[signal] ?? 1) : (code ?? 0))
  })

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => child.kill(sig))
  }
}
