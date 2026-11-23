import { spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

function resolveDeepseekAcpBin() {
  if (process.env.DEEPSEEK_ACP_BIN) return process.env.DEEPSEEK_ACP_BIN
  const execDir = dirname(process.execPath)
  let realExecDir = execDir
  try {
    realExecDir = dirname(realpathSync(process.execPath))
  } catch {
    // ignore realpath failures
  }
  const candidates = [
    join(execDir, 'node_modules', 'deepseek-acp', 'lib', 'bin.js'),
    join(realExecDir, 'node_modules', 'deepseek-acp', 'lib', 'bin.js'),
    process.env.APPDATA
      ? join(process.env.APPDATA, 'npm', 'node_modules', 'deepseek-acp', 'lib', 'bin.js')
      : null,
    join(execDir, '..', 'lib', 'node_modules', 'deepseek-acp', 'lib', 'bin.js'),
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(
    `Unable to locate deepseek-acp/lib/bin.js (checked: ${candidates.join(', ')}). Set DEEPSEEK_ACP_BIN to override.`,
  )
}

const DEEPSEEK_ACP_BIN = resolveDeepseekAcpBin()
const MCP_CONFIG_PATH =
  process.env.DEEPSEEK_MCP_SERVERS_FILE || join(__dirname, 'deepseek-mcp-servers.json')

const SESSION_METHODS = new Set(['session/new', 'session/load', 'session/resume', 'session/fork'])

function loadExtraMcpServers() {
  if (!existsSync(MCP_CONFIG_PATH)) {
    process.stderr.write(`[deepseek-acp-mcp-proxy] MCP config not found: ${MCP_CONFIG_PATH}\n`)
    return []
  }
  try {
    const raw = readFileSync(MCP_CONFIG_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      process.stderr.write(`[deepseek-acp-mcp-proxy] Expected JSON array in ${MCP_CONFIG_PATH}\n`)
      return []
    }
    return parsed
  } catch (err) {
    process.stderr.write(
      `[deepseek-acp-mcp-proxy] Failed to load ${MCP_CONFIG_PATH}: ${err?.message ?? err}\n`,
    )
    return []
  }
}

function rewriteClientLine(line) {
  if (!line.trim()) return line
  try {
    const msg = JSON.parse(line)
    if (msg && typeof msg === 'object' && SESSION_METHODS.has(msg.method) && msg.params && typeof msg.params === 'object') {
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

function rewriteAgentLine(line) {
  if (!line.trim()) return line
  try {
    const msg = JSON.parse(line)
    const opts = msg?.result?.configOptions
    if (Array.isArray(opts)) {
      let changed = false
      // Compatibility shim: T3 Code groups `reasoning` under `thought_level` rather than `model`.
      for (const opt of opts) {
        if (opt?.id === 'reasoning' && opt?.category === 'model') {
          opt.category = 'thought_level'
          changed = true
        }
      }
      if (changed) return JSON.stringify(msg)
    }
  } catch {
    // pass through non-JSON lines unchanged
  }
  return line
}

const child = spawn(process.execPath, [DEEPSEEK_ACP_BIN, ...process.argv.slice(2)], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: process.env,
})

child.on('error', (err) => {
  process.stderr.write(
    `[deepseek-acp-mcp-proxy] Failed to spawn ${DEEPSEEK_ACP_BIN}: ${err?.message ?? err}\n`,
  )
  process.exit(1)
})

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

let outBuf = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  outBuf += chunk
  const lines = outBuf.split('\n')
  outBuf = lines.pop() ?? ''
  for (const line of lines) {
    const cleaned = line.endsWith('\r') ? line.slice(0, -1) : line
    process.stdout.write(rewriteAgentLine(cleaned) + '\n')
  }
})
child.stdout.on('end', () => {
  if (outBuf.length > 0) {
    process.stdout.write(rewriteAgentLine(outBuf) + '\n')
    outBuf = ''
  }
})

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
  } else {
    process.exit(code ?? 0)
  }
})

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => child.kill(sig))
}
