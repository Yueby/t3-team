# AI-Guided Setup Runbook (`t3-team`)

> **For AI assistants**: The user asked you to set up this machine's T3 Code multi-agent orchestration environment using `~/.agents/t3-team`. Follow the phases below in order, verify each step, and only ask the user when interactive login, credentials, or a machine-specific preference is required. Never write secrets/tokens into git-tracked files.

---

## Phase 1: Install Required CLIs & Hardlinks

1. Check whether this repo is already at `~/.agents/t3-team`.
2. Run the bundled installer (it checks Node.js `>= 22.19.0` — `^24.22.3 || >= 26.13.1` recommended for `@deepseek-ai/dsh@0.3+` — installs missing required CLIs: `@openai/codex`, `agy`, `@deepseek-ai/dsh`, `deepseek-acp >= 0.14.0` — `claude` is optional and never auto-installed — copies files to `~/.agents/t3-team`, installs a `post-merge` git hook, injects the `t3-team` block (between `<!-- t3-team:begin/end -->` markers) into the agent global rules files without touching the rest of them, and creates `SKILL.md` hardlinks; `~/.claude` is synced only if Claude Code is present):
   - **Windows (PowerShell)**:
     ```powershell
     powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -ConfigureT3
     ```
   - **macOS / Linux**:
     ```bash
     bash "$HOME/.agents/t3-team/install.sh" --configure-t3
     ```
   If an existing user hook is preserved, run the installer with `-SkipInstall` or `--skip-install` after updates. If the installer reports malformed markers, preserve the affected file, resolve the ambiguous boundaries with its owner, then rerun the sync.
3. Run the built-in doctor to verify CLIs, rules blocks, hardlinks, `deepseek-acp` version, T3 settings, and search MCP initialization. Repeat it after Phase 2 if a new machine still needs credentials or provider settings.
   - Windows: `powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -Check`
   - macOS / Linux: `bash "$HOME/.agents/t3-team/install.sh" --check`
4. If `node` is missing or `< 22.19.0` (`< 24.22.3` for `@deepseek-ai/dsh@0.3+`), help the user upgrade Node.js first and re-run the installer. If `deepseek-acp` lives in a non-standard path, note `DEEPSEEK_ACP_BIN` overrides auto-discovery (the proxy already checks `npm root -g` automatically).

---

## Phase 2: Configure DeepSeek Harness ACP & External Search MCPs in T3 Code

`deepseek-acp` does **not** include built-in web/doc search tools. This pack solves that with `deepseek-acp-mcp-proxy.mjs`, which injects every server in `~/.agents/t3-team/deepseek-mcp-servers.json` into ACP `session/new`, `session/load`, `session/resume`, and `session/fork` calls (while `deepseek-acp >= 0.14.0` natively handles `reasoning` `thought_level` categorization).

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
- Optional: when using a custom provider (e.g. `deepseek-api`) in `~/.dsh/deepseek-acp/settings.yaml`, `deepseek-acp` still mounts the built-in `deepseek-official` routes alongside it; hide `deepseek-official::deepseek-flash` and `deepseek-official::deepseek-v4-pro` under `providerModelPreferences.acpRegistry_deepseek_harness.hiddenModels` so only your custom DeepSeek model stays visible.

### 2.2 Configure DSH / DeepSeek ACP Environment Variables & Credentials

`deepseek-acp` runs inside T3 Code (a GUI app that does not inherit shell `.zshrc`/profile exports), so configure credentials and endpoints via one of these sanctioned paths (**never** commit keys into `~/.agents/t3-team/`):

- **`DEEPSEEK_API_KEY`** (required, choose one):
  - **Recommended**: Run `deepseek-acp --setup` in terminal (saves `DEEPSEEK_API_KEY` into `~/.dsh/.credentials.yaml` with `0600` permissions, independent of GUI env inheritance).
  - **Alternative**: Set `DEEPSEEK_API_KEY` inside T3 Code -> **DeepSeek Harness** -> **Environment** (marked sensitive).
  - **DSH 0.2+ precedence caveat**: `~/.dsh/.credentials.yaml` **overrides** the `DEEPSEEK_API_KEY` env var passed from T3 Code. If you ever rotate keys after running `--setup`, re-run `deepseek-acp --setup` (or remove `DEEPSEEK_API_KEY` from `~/.dsh/.credentials.yaml`).
- **Custom OpenAI-compatible gateway (any provider name & flash model id)**:
  - Define your provider (e.g. `deepseek-api`, model `deepseek-flash` or a versioned flash id such as `deepseek-v4.1-flash-1214`, `apiKeyEnv: DEEPSEEK_API_KEY`) under `llm-pi-ai.providers` in machine-local `~/.dsh/deepseek-acp/settings.yaml`.
  - When a single custom provider is defined there, `-ConfigureT3` / `--configure-t3` automatically sets `DEEPSEEK_ACP_PROVIDER=<that-provider>` if unset (and `DEEPSEEK_BASE_URL` is not needed). `@explorer` automatically resolves the custom `flash` route from `orchestrator_capabilities` regardless of provider name or versioned model id (so you do not need to edit git-tracked `SKILL.md`).
- **Official / direct DeepSeek route (`deepseek-official`)**:
  - Leave `DEEPSEEK_ACP_PROVIDER` unset; only set `DEEPSEEK_BASE_URL` if using a custom DeepSeek-compatible base URL.
- **Optional DSH / Proxy environment variables** (set in T3 Code -> DeepSeek Harness -> Environment only when needed):
  - `DSH_HOME`: set an absolute path. The installer and doctor use the DeepSeek Harness instance's setting first, then the process environment, then `~/.dsh`. Keep credentials and `deepseek-acp/settings.yaml` under the same effective directory.
  - `DSH_AGENTS_HOME`: override default `~/.agents` directory (where DSH reads `AGENTS.md` and `skills/`).
  - `DEEPSEEK_ACP_BIN`: override auto-discovered `deepseek-acp/lib/bin.js` path for `deepseek-acp-mcp-proxy.mjs`.
  - `DEEPSEEK_DISABLE_MCP`: comma-separated MCP names to temporarily disable (e.g. `exa,deepwiki`).
  - `DEEPSEEK_ACP_LSP_SERVERS`: custom LSP servers JSON (replaces default `typescript-language-server` / `pyright` / `gopls` / `rust-analyzer`).
  - `DEEPSEEK_ACP_PROMPT_SUGGESTIONS`: automatically set to `false` by `-ConfigureT3` / `--configure-t3` to disable the extra per-turn follow-up suggestion request in `deepseek-acp >= 0.14.0` (recommended for `@explorer` subagents to avoid extra billed calls).

### 2.3 Verify / Customize DSH Search MCPs (`deepseek-mcp-servers.json`)

Default read-only search MCPs mounted on `@explorer`:
- `context7` (`https://mcp.context7.com/mcp`) — up-to-date library/framework docs
- `deepwiki` (`https://mcp.deepwiki.com/mcp`) — GitHub repository architecture & wiki docs
- `gh_grep` (`https://mcp.grep.app`) — literal code search across public GitHub repos
- `exa` (`https://mcp.exa.ai/mcp`) — general web search & URL fetch

**`deepseek-acp >= 0.14.0` MCP startup behavior**: `failOnStartupError` is `false` — an unreachable server reports a failed startup card and retries in the background instead of aborting `session/new`. Still, verify reachability and disable any blocked servers so `@explorer` starts cleanly:
- Run `node ~/.agents/t3-team/setup-helper.mjs --check-mcp` (or `install.ps1 -Check` / `install.sh --check`). HTTP services must return a successful JSON-RPC initialize response via JSON or SSE. Verify stdio services in the live smoke test. The doctor does not execute local server commands.
- If any endpoint is unreachable or the user prefers machine-local overrides / private API-key search MCPs (e.g., Tavily, Brave, SearXNG), put them in the **git-ignored** `~/.agents/t3-team/deepseek-mcp-servers.local.json` (merges by `name` over `deepseek-mcp-servers.json`, supports `"disabled": true` to turn off a base entry without touching git-tracked files). Supported `deepseek-acp` entry schemas:
  - **Streamable HTTP**: `{ "type": "http", "name": "...", "url": "https://...", "headers": [{ "name": "...", "value": "..." }] }`
  - **Stdio** (omit `type`): `{ "name": "...", "command": "node", "args": ["..."], "env": [{ "name": "...", "value": "..." }] }`
- **Keep `@explorer` strictly read-only**: do **not** add mutating local MCPs into `deepseek-mcp-servers.json` (DeepSeek's `sandbox: "read-only"` does not block external MCP write tools).

### 2.4 Optional: Standalone `dsh` / `dsh-tui` Provider Setup

Only if the user also uses standalone `dsh` / `dsh-tui` outside T3 Code:
- Ask whether they use official DeepSeek credentials or a custom OpenAI-compatible relay (`~/.dsh/profiles/<profile>/cordis.patch.yml`).
- If using a custom relay, keep API keys in environment variables (`apiKeyEnv`) rather than plaintext YAML, and disable `web-search-deepseek` / `llm-deepseek` if official DeepSeek account auth is unused.

---

### 2.5 Optional: Pi as Gemini Orchestrator & Cross-Driver Fallback (`@fixer`, `@designer`, `@oracle`)

`SKILL.md` ("Cross-Driver Fallback") sends `@fixer` to `gemini-api/gemini-helium`, `@designer` to `gemini-api/gemini-4-neon`, and `@oracle` to `gemini-api/gemini-4-carbon` on `pi` (all `thinking: high`) only after every instance of the role's primary driver fails with quota / credit / rate-limit / auth errors. If Helium is absent from a legacy Pi catalog, `@fixer` can use Neon with `thinking: high` and report the substitution. A failed Pi dispatch ends the fallback. Pi can also act as the top-level Orchestrator in T3 Code. Skip this section if the user does not use Pi.

1. **Pi CLI** (`pi`) must be installed (the installer does not install it) and have a token-billed Gemini model provider named `gemini-api` in `~/.pi/agent/models.json`. Configure `gemini-api/gemini-helium`, `gemini-api/gemini-4-neon`, and `gemini-api/gemini-4-carbon` with `thinking: high` support per model. A legacy catalog can omit Helium and use Neon for `@fixer`. The optional `deepseek-api` provider can expose `deepseek-api/deepseek-flash`. Keep provider names consistent across machines (avoid built-in Pi provider names such as `google` or `deepseek`). That file holds API keys and is machine-local: ask the user for it or have them configure it; **never** commit it or copy keys into `~/.agents/t3-team/`.
2. In T3 Code, add / enable the **Pi** provider instance (`providerInstanceId: pi`).
3. **Disable Pi terminal extensions only (`--no-extensions`).** In T3 Code, Pi should not load terminal plugins such as `pi-subagents` or interactive TUI extensions (they collide with T3 Code's `delegate_task`), **but** it should keep MCP servers, skills (Pi auto-discovers `~/.agents/skills/t3-team/SKILL.md`), and context files (project `AGENTS.md` + `~/.pi/agent/AGENTS.md`, which the installer syncs with the managed `t3-team` block). Run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -ConfigureT3
   ```
   (macOS / Linux: `bash "$HOME/.agents/t3-team/install.sh" --configure-t3`.) It sets `providerInstances.pi.config.launchArgs` to:
   ```text
   --no-extensions
   ```
   Extra args the user already has (e.g. `--approve`) are kept, and obsolete `--no-mcp` / `--no-skills` / `--no-context-files` flags are removed automatically. If no `pi` instance exists in `settings.json` it is created only when the `pi` CLI is on `PATH`; otherwise the step prints a NOTE and you re-run it after adding Pi. `-Check` / `--check` reports `OK` / `WARN` for these args and a plain `NOTE` when Pi is not configured.
4. **Scope-guard standalone Pi subagent rules.** If `~/.pi/agent/AGENTS.md` has a standalone Pi subagent routing section (e.g. routing UI to a `designer` subagent or lookup to `scout`), add a guard stating it applies only in standalone terminal Pi when `pi-subagents` is loaded and must be ignored inside T3 Code.
5. This only affects Pi sessions started by T3 Code; the user's own terminal `pi` keeps all its plugins. Restart T3 Code (or start a new thread) so new Pi sessions pick up the args.

## Phase 3: Provider Logins & Live Verification in T3 Code

1. Ask the user to sign in and enable the providers in T3 Code (restart T3 Code after editing `settings.json`):
   - **Codex** (`codex`)
   - **Antigravity** (`antigravity`)
   - **DeepSeek Harness** (`acpRegistry_deepseek_harness`)
   - *(Optional)* **Pi** (`pi`) — for Gemini cross-driver fallbacks (`@fixer`, `@designer`, `@oracle`)
   - *(Optional)* **Claude** (`claudeAgent`) — no longer required by any role
2. Inside a T3 Code thread, use the result from `orchestrator_capabilities` (call it if you have not already) and verify:
   - All active `providerInstanceId` values match `~/.agents/t3-team/SKILL.md`.
   - Verify each Standard primary model and its options in the `SKILL.md` role table, applying the custom Flash exception there. Report unsupported targets before changing any model preferences. If customizing models, align the role table, difficulty matrix, and final retry targets.
   - Simple, Complex, and Exceptional settings are optional for setup. Verify those targets when selected, including the Exceptional `@fixer` model. Check Pi fallbacks separately in step 4.
   - *(Optional)* If the user has several accounts of one provider (e.g. a second Antigravity login), confirm each shows up as its own instance with `canRunChildTask: true`; "Same-Driver Failover" in `SKILL.md` rotates between them automatically.
3. Run a minimal read-only smoke test on `@explorer` (e.g., ask it to confirm which external search MCP tools are mounted) to verify `deepseek-acp-mcp-proxy.mjs` + `deepseek-mcp-servers.json` start cleanly with zero errors.
4. *(If Pi is used, see 2.5)* Verify `pi` has `canRunChildTask: true`, empty `constraints`, and the exact model IDs from §2.5 with `thinking: high`. Report unverified routes if the catalog is truncated. After an eligible provider error, the orchestrator may use a single targeted `search: "gemini"` capabilities call to verify missing entries. Use legacy Neon for `@fixer` only when a complete result confirms Helium is absent. For the live Pi smoke test, ask a read-only child to list its tools and verify that terminal extensions such as `pi-subagents` are absent.

---

## Phase 4: Optional Local MCP Alignment Across Providers

If the user has local MCP servers (e.g., project tooling, database, editor bridges) that should be shared across write-capable providers:
- **Claude Code**: `~/.claude.json` (`mcpServers`)
- **Codex**: `~/.codex/config.toml` (`[mcp_servers.<name>]`), verify with `codex mcp list`
- **Antigravity**: `~/.gemini/config/mcp_config.json` (`mcpServers`).
  - **Windows T3 Code caveat**: T3 Code creates an isolated `~/.t3/userdata/providers/antigravity/<id>/config/mcp_config.json` that is **not** automatically linked to `~/.gemini/config/mcp_config.json`. Run `powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -LinkAntigravityMcp` (outside Antigravity's sandboxed session if blocked) so T3 Code's Antigravity threads share the same MCP config.
  - Keep any `mcp_config.json.bak.*` backups private. They contain the previous per-instance configuration.
  - **Antigravity skill caveat**: Antigravity ignores directory Junctions in `~/.gemini/config/skills/`; always install extra skills as real directories (not Junctions).

---

## Completion Checklist

Report back to the user with:
- [ ] Node.js version & required CLIs (`codex`, `agy`, `dsh`, `deepseek-acp`) status (`claude` optional)
- [ ] Rules blocks present in the agents' global rules files and `SKILL.md` hardlinks verified intact (`~/.claude` synced only when present)
- [ ] T3 Code `acpRegistry_deepseek_harness` pointing to `deepseek-acp-mcp-proxy.mjs`
- [ ] *(If Pi is used)* T3 Code `pi` instance has `launchArgs` set to `--no-extensions` (MCP, skills & context files enabled), `~/.pi/agent/AGENTS.md` has the `t3-team` block, and each Pi fallback model in §2.5 is available by exact ID with `thinking: high` support (legacy catalogs may use Neon for `@fixer` only when Helium is absent)
- [ ] DSH credentials & env vars verified (`DEEPSEEK_API_KEY` via `deepseek-acp --setup` or T3 env, plus `DEEPSEEK_BASE_URL` if using a custom endpoint)
- [ ] Search MCPs (`context7`, `deepwiki`, `gh_grep`, `exa`) verified reachable / customized
- [ ] Any remaining interactive steps (e.g., T3 Code restart, provider sign-in, API keys)
