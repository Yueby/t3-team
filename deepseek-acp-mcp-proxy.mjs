import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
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

const MCP_CONFIG_PATH =
  process.env.DEEPSEEK_MCP_SERVERS_FILE || join(__dirname, 'deepseek-mcp-servers.json')
const LOCAL_MCP_CONFIG_PATH =
  process.env.DEEPSEEK_MCP_SERVERS_LOCAL_FILE || join(__dirname, 'deepseek-mcp-servers.local.json')

const SESSION_METHODS = new Set(['session/new', 'session/load', 'session/resume', 'session/fork'])

function readMcpArray(filePath, { required, strict }) {
  if (!required && !existsSync(filePath)) return []
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (!Array.isArray(parsed)) throw new Error()
    return parsed
  } catch {
    // JSON parse errors can contain excerpts of headers and credentials.
    const message = `Missing or invalid ${filePath === MCP_CONFIG_PATH ? 'base' : 'local'} MCP config (expected a JSON array)`
    if (strict) throw new Error(message)
    process.stderr.write(`[deepseek-acp-mcp-proxy] ${message}\n`)
    return []
  }
}

export function loadExtraMcpServers({ strict = false } = {}) {
  const base = readMcpArray(MCP_CONFIG_PATH, { required: true, strict })
  const local = readMcpArray(LOCAL_MCP_CONFIG_PATH, {
    required: Boolean(process.env.DEEPSEEK_MCP_SERVERS_LOCAL_FILE), strict,
  })
  const disabledByEnv = new Set(
    (process.env.DEEPSEEK_DISABLE_MCP || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )

  const byName = new Map()
  for (const server of [...base, ...local]) {
    if (typeof server?.name !== 'string' || !server.name.trim()) {
      if (strict) throw new Error('MCP entry missing a name')
      continue
    }
    byName.set(server.name, server)
  }

  const active = []
  for (const server of byName.values()) {
    if (server.disabled === true || disabledByEnv.has(server.name)) continue
    const { disabled: _ignored, ...clean } = server
    active.push(clean)
  }
  return active
}

function rewriteClientLine(line) {
  if (!line.trim()) return line
  try {
    const msg = JSON.parse(line)
    if (
      msg &&
      typeof msg === 'object' &&
      SESSION_METHODS.has(msg.method) &&
      msg.params &&
      typeof msg.params === 'object'
    ) {
      const extra = loadExtraMcpServers()
      if (extra.length > 0) {
        const existing = Array.isArray(msg.params.mcpServers) ? msg.params.mcpServers : []
        const seen = new Set(existing.map((s) => s?.name).filter(Boolean))
        const merged = [...existing]
        for (const server of extra) {
          if (server?.name && !seen.has(server.name)) {
            merged.push(server)
            seen.add(server.name)
          }
        }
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
  const child = spawn(process.execPath, [DEEPSEEK_ACP_BIN, ...process.argv.slice(2)], {
    stdio: ['pipe', 'inherit', 'inherit'],
    env: process.env,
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
      child.stdin.write(rewriteClientLine(cleaned) + '\n')
    }
  })
  process.stdin.on('end', () => {
    if (inBuf.length > 0) {
      child.stdin.write(rewriteClientLine(inBuf) + '\n')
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
