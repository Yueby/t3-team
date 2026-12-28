# AI-Guided Setup Runbook (`t3-team`)

> **For AI assistants**: The user asked you to set up this machine's T3 Code multi-agent orchestration environment using `~/.agents/t3-team`. Follow the phases below in order, verify each step, and only ask the user when interactive login, credentials, or a machine-specific preference is required. Never write secrets/tokens into git-tracked files.

---

## Phase 1: Install Required CLIs & Hardlinks

1. Check whether this repo is already at `~/.agents/t3-team`. If the user excludes Pi, append `-NoPi` (PowerShell) or `--no-pi` (Bash) to all installer and doctor commands. Skip Pi CLI installation, section 2.5, the Pi smoke test and Gemini checks. Keep the DSH checks. This option leaves existing Pi settings alone. An enabled Pi remains visible to T3 until disabled or explicitly excluded by the user.
2. Run the bundled installer. It checks Node.js `>= 22.19.0` (`^24.22.3 || >= 26.13.1` recommended for DSH) and installs missing `@openai/codex`, `agy`, `@earendil-works/pi-coding-agent`, `@deepseek-ai/dsh` and `deepseek-acp >= 0.14.0`. It copies the pack, installs a `post-merge` hook, syncs managed rules blocks and creates `SKILL.md` hardlinks. Claude remains optional. If this machine needs a new Kimi endpoint, see section 2.5 before running or rerun with the same flag afterward.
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

## Phase 2: Configure Pi Kimi, DeepSeek Harness & External Search in T3 Code

`@explorer` defaults to Pi Kimi (section 2.5). Configure DSH as well for fallback, enforced read-only tasks and searches needing the tools below.

To compare Kimi on both hosts, first verify both live catalogs. DSH supports [third-party providers](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md), but its T3 ACP profile has its own routes. Use the same model revision, equivalent effort and the same public queries and local fixture. Record startup time separately from tool latency, approval count, correctness and failed lookups. Mark an unavailable route as untested. A Flash run on a different model cannot establish which harness runs Kimi better.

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
  - When a single custom provider is defined there, `-ConfigureT3` / `--configure-t3` sets `DEEPSEEK_ACP_PROVIDER` if unset. With multiple providers, preserve an existing selection or ask which one to use. For DSH fallback, resolve `<custom>::deepseek-flash` from the live catalog before versioned Flash routes. Ask on ties and keep the full ID, including its provider prefix.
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

Default read-only search MCPs mounted on the DSH fallback:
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

### 2.5 Pi Kimi for Explorer

1. Verify `pi --version`. If automatic installation failed, run `npm install -g @earendil-works/pi-coding-agent` and check that `pi` is on the PATH visible to T3 Code.
2. Check provider names and model IDs in the machine-local `~/.pi/agent/models.json`. If T3 Code uses a custom `PI_CODING_AGENT_DIR`, set the same absolute path in the installer environment. Preserve endpoints and credentials. Never print the file or copy keys.
   - Match the exact model ID `kimi-k3.2-flash` across all providers. Prefer a matching `kimi-api`. Otherwise reuse the sole match, even if another provider named `kimi-api` exists without the model.
   - With multiple nonpreferred matches, ask which one to use. For setup and doctor checks, set `$env:T3_TEAM_KIMI_PROVIDER = 'moonshot'` (PowerShell) or `export T3_TEAM_KIMI_PROVIDER=moonshot` (Bash), substituting the chosen provider name. This selects an existing match only. Use the full ID, e.g. `moonshot/kimi-k3.2-flash`, for the T3 child. Never rename providers or duplicate the model to resolve ambiguity.
3. Only if no provider offers this model, add it to the existing `kimi-api` or configure a new `kimi-api`. For a new provider, obtain the user's trusted OpenAI-compatible API base URL serving `kimi-k3.2-flash`. Set `$env:KIMI_BASE_URL = '<API base URL>'` in PowerShell or `export KIMI_BASE_URL='<API base URL>'` in Bash for the installer. Use a URL without credentials or query parameters. Never guess a relay or assume DSH credentials cover Kimi. Supply `KIMI_API_KEY` through the Pi provider's sensitive environment in T3 Code or a secure inherited environment. The local configuration references `$KIMI_API_KEY` by name. Never request a key in chat.
4. Rerun Phase 1 with `-ConfigureT3` / `--configure-t3` to add the missing model and configure Pi. If the endpoint is unavailable, report the missing input and retain DSH fallback. Verify `pi --no-extensions --list-models kimi-k3.2-flash` shows the selected provider and exact model. Listing a model alone does not verify credentials.
5. Enable T3 Code provider `pi`. Keep `--no-extensions`, skills and context files enabled. This disables automatic discovery, including Pi 1.12's built-in MCP extension. Configuration adds explicit `-e` paths for installed search packages under the Pi agent directory's `npm/node_modules`. Review any existing extension flags for conflicts, especially terminal subagents.
   - For web search and page extraction, use `pi install npm:pi-web-access`.
   - For library docs, use `pi install npm:@dreki-gg/pi-context7`.
   - For local index search, use `pi install npm:@ff-labs/pi-fff`. The T3 default is `--fff-mode tools-only`.
   - These packages are optional. The commands also register plugins for terminal Pi. Only install packages the user wants and trusts. Rerun configuration after package changes. A missing plugin leaves its lookup to DSH or the remaining local tools.
6. Restart T3 Code if settings or environment changed. Run the doctor again and verify both targets in Phase 3.

**Optional Gemini fallbacks**: configure token-billed `gemini-api/gemini-helium` (Fixer), `gemini-api/gemini-4-neon` (Designer) and `gemini-api/gemini-4-carbon` (Oracle) with `thinking: high`. Follow the legacy Helium exception in `SKILL.md`. These models are independent of Kimi.

## Phase 3: Provider Logins & Live Verification in T3 Code

1. Ask the user to sign in and enable the providers in T3 Code (restart T3 Code after editing `settings.json`):
   - **Codex** (`codex`)
   - **Antigravity** (`antigravity`)
   - **Pi** (`pi`) — Kimi for Explorer when selected
   - **DeepSeek Harness** (`acpRegistry_deepseek_harness`) — Explorer fallback or primary without Pi
   - *(Optional)* **Claude** (`claudeAgent`) — no longer required by any role
2. Inside a T3 Code thread, use the result from `orchestrator_capabilities` (call it if you have not already) and verify:
   - All active `providerInstanceId` values match `~/.agents/t3-team/SKILL.md`.
   - Verify each Standard primary target and the DSH fallback against `SKILL.md`. Check other tiers when selected. Report unverified routes if the catalog is truncated. Prefer `search: "flash"` for the initial Explorer lookup.
   - *(Optional)* If the user has several accounts of one provider (e.g. a second Antigravity login), confirm each shows up as its own instance with `canRunChildTask: true`; "Same-Driver Failover" in `SKILL.md` rotates between them automatically.
3. Verify the selected instances allow child tasks with empty constraints. For Pi, use the resolved `<provider>/kimi-k3.2-flash` with `thinking: low` and `runtimeMode: "inherit"`. Give a read-only brief scoped to one known file and public queries. Inheritance may allow writes or require approval depending on the parent. Use DSH for enforced read-only access. Confirm Pi terminal subagents are absent. Verify actual tool results for a known local match, a library lookup, a public search and a page fetch. Report missing tools or rate limits separately from model failures.
4. Test DSH independently with the resolved Flash route and `sandbox: "read-only"`. If the user chose Kimi on DSH, require the exact `<provider>::kimi-k3.2-flash` in the live DSH catalog and check that route's reasoning and sandbox options. Do not infer DSH support from Pi or copy credentials between them. Verify the expected search tools (subject to local overrides) and call one with a public query. Report missing tools. Check optional Gemini targets separately if configured.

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
- [ ] Node.js version & required CLIs (`codex`, `agy`, `dsh`, `deepseek-acp`) status (`pi` when selected, `claude` optional)
- [ ] Rules blocks present in the agents' global rules files and `SKILL.md` hardlinks verified intact (`~/.claude` synced only when present)
- [ ] T3 Code `acpRegistry_deepseek_harness` pointing to `deepseek-acp-mcp-proxy.mjs`
- [ ] When selected, Pi has `--no-extensions`, explicit search plugins as available, the managed rules block and a successful live read with `<provider>/kimi-k3.2-flash` and `thinking: low`
- [ ] DSH Flash fallback verified separately with `sandbox: "read-only"`
- [ ] DSH credentials & env vars verified (`DEEPSEEK_API_KEY` via `deepseek-acp --setup` or T3 env, plus `DEEPSEEK_BASE_URL` if using a custom endpoint)
- [ ] Search MCPs (`context7`, `deepwiki`, `gh_grep`, `exa`) verified reachable / customized
- [ ] Any remaining interactive steps (e.g., T3 Code restart, provider sign-in, API keys)
