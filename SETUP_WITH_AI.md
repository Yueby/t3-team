# AI-Guided Setup Runbook (`t3-team`)

> **For AI assistants**: The user asked you to set up this machine's T3 Code multi-agent orchestration environment using `~/.agents/t3-team`. Follow the phases below in order, verify each step, and only ask the user when interactive login, credentials, or a machine-specific preference is required. Never write secrets/tokens into git-tracked files.

---

## Phase 1: Install Required CLIs & Hardlinks

1. Check whether this repo is already at `~/.agents/t3-team`.
2. Run the bundled installer (it checks Node.js `>= 22.19.0`, installs any missing CLIs: `claude`, `@openai/codex`, `agy`, `@deepseek-ai/dsh`, `deepseek-acp`, idempotently patches the upstream `deepseek-acp/lib/config/options.js` `category: 'model'` -> `'thought_level'` bug, copies files to `~/.agents/t3-team`, installs a `post-merge` git hook, injects the `t3-team` block (between `<!-- t3-team:begin/end -->` markers) into the 4 agent global rules files without touching the rest of them, and creates 4 `SKILL.md` hardlinks):
   - **Windows (PowerShell)**:
     ```powershell
     powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -ConfigureT3
     ```
   - **macOS / Linux**:
     ```bash
     chmod +x "$HOME/.agents/t3-team/install.sh" && "$HOME/.agents/t3-team/install.sh" --configure-t3
     ```
3. Run the built-in doctor to verify CLIs, rules blocks, hardlinks, `deepseek-acp` patch, T3 settings, and search MCP reachability:
   - Windows: `powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -Check`
   - macOS / Linux: `"$HOME/.agents/t3-team/install.sh" --check`
4. If `node` is missing or `< 22.19.0`, help the user upgrade Node.js first (`deepseek-acp` requires `>= 22.19.0`) and re-run the installer. If `deepseek-acp` lives in a non-standard path, note `DEEPSEEK_ACP_BIN` overrides auto-discovery (the proxy already checks `npm root -g` automatically).

---

## Phase 2: Configure DeepSeek Harness ACP & External Search MCPs in T3 Code

`deepseek-acp` does **not** include built-in web/doc search tools. This pack solves that with `deepseek-acp-mcp-proxy.mjs`, which:
- Injects every server in `~/.agents/t3-team/deepseek-mcp-servers.json` into ACP `session/new`, `session/load`, `session/resume`, and `session/fork` calls.
- Normalizes DeepSeek's `reasoning` option category to `thought_level` so T3 Code displays reasoning effort controls properly.

### 2.1 Configure T3 Code `settings.json`

Inspect T3 Code's settings file (`%USERPROFILE%\.t3\userdata\settings.json` on Windows, `~/.t3/userdata/settings.json` on macOS/Linux). Ensure `providerInstances.acpRegistry_deepseek_harness` points at the proxy script (preserve all existing unrelated settings and redacted secrets!):

```json
{
  "providerInstances": {
    "acpRegistry_deepseek_harness": {
      "driver": "acpRegistry",
      "displayName": "DeepSeek Harness",
      "enabled": true,
      "config": {
        "commandPath": "<ABSOLUTE_PATH_TO_NODE>",
        "commandArgs": [
          "<ABSOLUTE_HOME>/.agents/t3-team/deepseek-acp-mcp-proxy.mjs"
        ],
        "source": "local"
      }
    }
  }
}
```

- On Windows, use native backslashes escaped in JSON (e.g. `C:\\nvm4w\\nodejs\\node.exe` and `C:\\Users\\<User>\\.agents\\t3-team\\deepseek-acp-mcp-proxy.mjs`).
- Optional: hide deprecated `deepseek-v4-pro` under `providerModelPreferences.acpRegistry_deepseek_harness.hiddenModels` so `deepseek-flash` stays the clean default.

### 2.2 Configure DSH / DeepSeek ACP Environment Variables & Credentials

`deepseek-acp` runs inside T3 Code (a GUI app that does not inherit shell `.zshrc`/profile exports), so configure credentials and endpoints via one of these sanctioned paths (**never** commit keys into `~/.agents/t3-team/`):

- **`DEEPSEEK_API_KEY`** (required, choose one):
  - **Recommended**: Run `deepseek-acp --setup` in terminal (saves `DEEPSEEK_API_KEY` into `~/.dsh/.credentials.yaml` with `0600` permissions, independent of GUI env inheritance).
  - **Alternative**: Set `DEEPSEEK_API_KEY` inside T3 Code -> **DeepSeek Harness** -> **Environment** (marked sensitive).
  - **DSH 0.2 precedence caveat**: `~/.dsh/.credentials.yaml` **overrides** the `DEEPSEEK_API_KEY` env var passed from T3 Code. If you ever rotate keys after running `--setup`, re-run `deepseek-acp --setup` (or remove `DEEPSEEK_API_KEY` from `~/.dsh/.credentials.yaml`).
- **`DEEPSEEK_BASE_URL`** (required only if using a custom DeepSeek API endpoint / relay):
  - Set `DEEPSEEK_BASE_URL` in T3 Code -> **DeepSeek Harness** -> **Environment** (ask the user for their endpoint if they use a custom relay; leave unset for official DeepSeek API).
- **Optional DSH / Proxy environment variables** (set in T3 Code -> DeepSeek Harness -> Environment only when needed):
  - `DSH_HOME`: override default `~/.dsh` directory.
  - `DSH_AGENTS_HOME`: override default `~/.agents` directory (where DSH reads `AGENTS.md` and `skills/`).
  - `DEEPSEEK_ACP_BIN`: override auto-discovered `deepseek-acp/lib/bin.js` path for `deepseek-acp-mcp-proxy.mjs`.
  - `DEEPSEEK_DISABLE_MCP`: comma-separated MCP names to temporarily disable (e.g. `exa,deepwiki`).
  - `DEEPSEEK_ACP_LSP_SERVERS`: custom LSP servers JSON (replaces default `typescript-language-server` / `pyright` / `gopls` / `rust-analyzer`).

### 2.3 Verify / Customize DSH Search MCPs (`deepseek-mcp-servers.json`)

Default read-only search MCPs mounted on `@explorer`:
- `context7` (`https://mcp.context7.com/mcp`) — up-to-date library/framework docs
- `deepwiki` (`https://mcp.deepwiki.com/mcp`) — GitHub repository architecture & wiki docs
- `gh_grep` (`https://mcp.grep.app`) — literal code search across public GitHub repos
- `exa` (`https://mcp.exa.ai/mcp`) — general web search & URL fetch

**Critical `deepseek-acp` behavior**: `deepseek-acp` sets `failOnStartupError: true` on every mounted MCP server. If **any single endpoint** in `deepseek-mcp-servers.json` is unreachable or blocked on this machine's network, `@explorer` sessions will fail at `session/new`.
- Check reachability of the 4 URLs on this machine using `node ~/.agents/t3-team/patch-deepseek-acp.mjs --check-mcp` (or `install.ps1 -Check` / `install.sh --check`).
- If any endpoint is unreachable or the user prefers machine-local overrides / private API-key search MCPs (e.g., Tavily, Brave, SearXNG), put them in the **git-ignored** `~/.agents/t3-team/deepseek-mcp-servers.local.json` (merges by `name` over `deepseek-mcp-servers.json`, supports `"disabled": true` to turn off a base entry without touching git-tracked files). Supported `deepseek-acp` entry schemas:
  - **Streamable HTTP**: `{ "type": "http", "name": "...", "url": "https://...", "headers": [{ "name": "...", "value": "..." }] }`
  - **Stdio** (omit `type`): `{ "name": "...", "command": "node", "args": ["..."], "env": [{ "name": "...", "value": "..." }] }`
- **Keep `@explorer` strictly read-only**: do **not** add mutating local MCPs into `deepseek-mcp-servers.json` (DeepSeek's `sandbox: "read-only"` does not block external MCP write tools).

### 2.4 Optional: Standalone `dsh` / `dsh-tui` Provider Setup

Only if the user also uses standalone `dsh` / `dsh-tui` outside T3 Code:
- Ask whether they use official DeepSeek credentials or a custom OpenAI-compatible relay (`~/.dsh/profiles/<profile>/cordis.patch.yml`).
- If using a custom relay, keep API keys in environment variables (`apiKeyEnv`) rather than plaintext YAML, and disable `web-search-deepseek` / `llm-deepseek` if official DeepSeek account auth is unused.

---

### 2.5 Optional: Pi as the `@designer` Cross-Driver Fallback

`SKILL.md` ("Cross-Driver Fallback") sends `@designer` to `pi` / `gpt-load-gemini/gemini-4-neon` only after every Antigravity instance failed with quota / rate-limit / auth errors. Skip this section if the user does not use Pi.

1. **Pi CLI** (`pi`) must be installed (the installer does not install it) and have a model provider that exposes `gemini-4-neon` as `gpt-load-gemini/gemini-4-neon` in `~/.pi/agent/models.json`. That file holds API keys and is machine-local: ask the user for it or have them configure it; **never** commit it or copy keys into `~/.agents/t3-team/`.
2. In T3 Code, add / enable the **Pi** provider instance (`providerInstanceId: pi`).
3. **Launch plugin-free.** In T3 Code Pi is only a headless child, so it must start without extensions, MCP servers, skills and context files. Pi's own `~/.pi/agent/AGENTS.md` would otherwise tell the child to delegate UI work to a `designer` subagent that no longer exists, contradicting the role rule "do not start subagents". The installer does this for you:
   ```powershell
   powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -ConfigureT3
   ```
   (macOS / Linux: `install.sh --configure-t3`.) It sets `providerInstances.pi.config.launchArgs` to:
   ```text
   --no-extensions --no-mcp --no-skills --no-context-files
   ```
   Extra args the user already has (e.g. `--approve`) are kept; only missing flags are appended. If no `pi` instance exists in `settings.json` it is created only when the `pi` CLI is on `PATH`; otherwise the step prints a NOTE and you re-run it after adding Pi. `-Check` / `--check` reports `OK` / `WARN` for these args and a plain `NOTE` when Pi is not configured.
4. This only affects Pi sessions started by T3 Code; the user's own terminal `pi` keeps all its plugins. T3 Code still injects its own `mcp__t3-code__*` tools into every child session — that is expected and not a Pi plugin. Restart T3 Code (or start a new thread) so new Pi sessions pick up the args.

## Phase 3: Provider Logins & Live Verification in T3 Code

1. Ask the user to sign in and enable all 4 providers in T3 Code (restart T3 Code after editing `settings.json`):
   - **Claude** (`claudeAgent`)
   - **Codex** (`codex`)
   - **Antigravity** (`antigravity`)
   - **DeepSeek Harness** (`acpRegistry_deepseek_harness`)
2. Inside a T3 Code thread, run `orchestrator_capabilities` and verify:
   - All 4 `providerInstanceId` values match `~/.agents/t3-team/SKILL.md`.
   - Every `model` / `target.options` in the `SKILL.md` role table, plus the `@designer` fallback model in "Cross-Driver Fallback", is accepted on this machine. If model IDs differ on the new machine, update `~/.agents/t3-team/SKILL.md` (hardlinks propagate automatically).
   - *(Optional)* If the user has several accounts of one provider (e.g. a second Antigravity login), confirm each shows up as its own instance with `canRunChildTask: true`; "Same-Driver Failover" in `SKILL.md` rotates between them automatically.
3. Run a minimal read-only smoke test on `@explorer` (e.g., ask it to confirm which external search MCP tools are mounted) to verify `deepseek-acp-mcp-proxy.mjs` + `deepseek-mcp-servers.json` start cleanly with zero errors.
4. *(If Pi is used, see 2.5)* `orchestrator_capabilities` with `search: "neon"` should list `pi` with `canRunChildTask: true` and `gpt-load-gemini/gemini-4-neon`. Then delegate a read-only task to `pi` asking it to list its available tools: only `read, bash, powershell, edit, write` plus T3's own `mcp__t3-code__*` tools may appear — no Pi extension / MCP tools.

---

## Phase 4: Optional Local MCP Alignment Across Providers

If the user has local MCP servers (e.g., project tooling, database, editor bridges) that should be shared across write-capable providers:
- **Claude Code**: `~/.claude.json` (`mcpServers`)
- **Codex**: `~/.codex/config.toml` (`[mcp_servers.<name>]`), verify with `codex mcp list`
- **Antigravity**: `~/.gemini/config/mcp_config.json` (`mcpServers`).
  - **Windows T3 Code caveat**: T3 Code creates an isolated `~/.t3/userdata/providers/antigravity/<id>/config/mcp_config.json` that is **not** automatically linked to `~/.gemini/config/mcp_config.json`. Run `powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -LinkAntigravityMcp` (outside Antigravity's sandboxed session if blocked) so T3 Code's Antigravity threads share the same MCP config.
  - **Antigravity skill caveat**: Antigravity ignores directory Junctions in `~/.gemini/config/skills/`; always install extra skills as real directories (not Junctions).

---

## Completion Checklist

Report back to the user with:
- [ ] Node.js version & all 5 CLIs (`claude`, `codex`, `agy`, `dsh`, `deepseek-acp`) status
- [ ] 4 rules blocks present in the agents' global rules files and 4 `SKILL.md` hardlinks verified intact
- [ ] T3 Code `acpRegistry_deepseek_harness` pointing to `deepseek-acp-mcp-proxy.mjs`
- [ ] *(If Pi is used)* T3 Code `pi` instance has plugin-free `launchArgs` (`--no-extensions --no-mcp --no-skills --no-context-files`) and `gpt-load-gemini/gemini-4-neon` is available
- [ ] DSH credentials & env vars verified (`DEEPSEEK_API_KEY` via `deepseek-acp --setup` or T3 env, plus `DEEPSEEK_BASE_URL` if using a custom endpoint)
- [ ] Search MCPs (`context7`, `deepwiki`, `gh_grep`, `exa`) verified reachable / customized
- [ ] Any remaining interactive steps (e.g., T3 Code restart, provider sign-in, API keys)
