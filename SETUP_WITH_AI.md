# AI-guided setup for t3-team

Preserve existing user settings and credentials. Keep secrets out of this repository, shell history and chat. Only ask for missing credentials, interactive sign-in or a choice between equally valid providers. In T3 Code, use the secure credential prompt for new secrets.

## Install or upgrade

1. Use Git, npm and Node.js `^24.22.3 || >=26.13.1` for the current DSH CLI. The ACP bridge itself requires Node.js 22.19.0 or later. Check `node -v` and `npm -v` first.
2. Clone `https://github.com/Yueby/t3-team.git` into `~/.agents/t3-team` if absent. For an existing checkout check for local changes and pull with `git pull --ff-only` when safe. For a standalone copy run the installer from its complete source directory. It copies the runtime files into the same target.
3. Run the appropriate installer below. It installs missing `codex`, `agy`, `dsh` and `deepseek-acp`, checks for ACP 0.14.0 or later, syncs marked rule blocks from `T3_RULES.md`, creates skill hardlinks and manages a post-merge hook in the installed checkout. Claude Code is optional.
4. The configure flag backs up changed T3 settings and points `acpRegistry_deepseek_harness` at Node with the absolute path to `~/.agents/t3-team/deepseek-acp-mcp-proxy.mjs` as its argument. Preserve unrelated provider settings. If necessary, set the path manually in the DeepSeek Harness provider UI. The launcher starts the third-party search server locally.
5. If a user hook was preserved, run `-SkipInstall` or `--skip-install` after updates to refresh links. Leave malformed rule markers untouched until the owner can identify the intended block. Old `-NoPi` and `--no-pi` flags are harmless. Existing Pi installations, rules and credentials are left alone.

Windows PowerShell

```powershell
powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -ConfigureT3
```

macOS or Linux

```bash
bash "$HOME/.agents/t3-team/install.sh" --configure-t3
```

## Model providers

Enable DeepSeek Harness, Codex and Antigravity in T3 Code and sign in where required. Check the DSH instance's `DSH_HOME` first, then the process environment, then `~/.dsh`. The ACP profile is `<DSH_HOME>/deepseek-acp/settings.yaml`. The YAML key `llm-pi-ai` belongs to DSH itself.

- For the official DeepSeek model, use `deepseek-acp --setup` or set `DEEPSEEK_API_KEY` as a sensitive DeepSeek Harness environment variable in T3 Code. Existing `<DSH_HOME>/.credentials.yaml` values can take precedence. Keep model authentication separate from web search.
- For a custom gateway, confirm its trusted URL, API type, model IDs, token limits and key variable with the user or their existing provider profile. Merge entries into the existing provider map. Never overwrite existing models, copy keys across providers or assume a gateway offers every model. Set each `apiKeyEnv` in the DSH instance's sensitive environment. Shell exports might be absent in GUI sessions.
- Configure the exact Kimi ID for Explorer if offered. A custom DeepSeek Flash ID such as `deepseek-v4.1-flash-1214` works as a backup or primary when Kimi is absent. Do not pick an unrelated Flash model. Keep any existing `DEEPSEEK_ACP_PROVIDER` selection. Setup selects a sole custom provider when unset. For multiple providers, verify the intended default with the user.
- For optional Gemini backups use the Google API adapter and `google` provider ID for thinking-level compatibility. Only include models offered by this endpoint. If the ID already points elsewhere, preserve it and ask before changing the route.

Example profile fragment for trusted compatible endpoints. Replace the example domains and include only supported entries. Repeat the Gemini model entry with IDs and names `gemini-4-neon` and `gemini-4-carbon` as available.

```yaml
llm-pi-ai:
  providers:
    kimi-api:
      displayName: Kimi
      api: openai-completions
      baseURL: https://kimi.example.invalid/v1
      apiKeyEnv: KIMI_API_KEY
      compat:
        supportsDeveloperRole: false
        supportsReasoningEffort: true
      models:
        - id: kimi-k3.2-flash
          name: Kimi K3.2 Flash
          contextWindow: 1048576
          maxTokens: 131072
          input: [text, image]
          reasoningEfforts: {low: low, high: high, max: max}
    google:
      displayName: Gemini
      api: google-generative-ai
      baseURL: https://gemini.example.invalid/v1beta
      apiKeyEnv: GEMINI_API_KEY
      models:
        - id: gemini-helium
          name: gemini-helium
          contextWindow: 1048576
          maxTokens: 65536
          input: [text, image]
          reasoningEfforts: {low: low, medium: medium, high: high}
```

Optional environment settings include `DEEPSEEK_ACP_BIN` for a nonstandard ACP entry point and `DSH_AGENTS_HOME` for the shared rules and skills directory. Setup defaults `DEEPSEEK_ACP_PROMPT_SUGGESTIONS` to `false` to avoid an extra follow-up request.

## Search

The standard installer installs [dsh-free-search@1.7.0](https://github.com/DDDMUC/dsh-free-search) under the installed pack's git-ignored `.runtime/`. The ACP launcher adds its [upstream stdio server](https://github.com/DDDMUC/dsh-free-search/blob/master/docs/mcp.md) as `free_search`. No DSH Web profile installation is needed. The launcher leaves `DEEPSEEK_ACP_PLUGINS` alone.

- On an upgrade, run the normal installer once without `-SkipInstall` or `--skip-install`. The post-merge hook only syncs files. If the package is missing, rerun the normal installer. The launcher never invokes npm.
- For public research, use the mounted tool ending in `__web_search` with `query` and optional `max_results`. Direct `engine: "auto"` tries keyless Bing followed by DuckDuckGo. Check that results match the query and use `__web_fetch` with a public HTTPS URL to confirm a source.
- To enable Explorer's keyed search order, put a JSON array of engine names such as `["exa","tavily"]` in the git-ignored `~/.agents/t3-team/.runtime/search-engines.json` on each machine. List only engines whose keys are already configured for the search server on that machine. The marker contains engine names only. It does not provision keys or guarantee cooldown behavior.
- Explorer reads the marker on the machine running the search. It tries listed engines in order of preference (Exa, then Tavily), then `engine: "auto"`. If the marker is missing, unreadable or invalid, Explorer uses only `auto`. Explicit engine choices and disabled services take priority.
- Do not collect, store or distribute a shared search key. The default server does not need a paid key. Only the DSH **model** provider requires its normal authentication. The default search process runs with Node file access limited to its package and without DeepSeek API credentials. Do not use the package's file or image tools for local data.
- To turn off the server, set `DEEPSEEK_DISABLE_MCP=free_search` or put `[{"name":"free_search","disabled":true}]` in `~/.agents/t3-team/deepseek-mcp-servers.local.json`. Keep private overrides in this git-ignored file. A matching entry replaces a default. A custom `DEEPSEEK_MCP_SERVERS_FILE` replaces the base configuration. T3-supplied servers take priority over injected names. For compatibility, disabling `exa` or `tavily` also disables the entire default server because the upstream stdio interface cannot hide individual engines. Restart the DSH instance after changes.
- Add only the remote services you want to the local JSON array. These open connections at session startup. Without them, use public documentation and repository pages via the search tools. The example below lists all three optional services.

```json
[
  {"name":"context7","type":"http","url":"https://mcp.context7.com/mcp","headers":[]},
  {"name":"deepwiki","type":"http","url":"https://mcp.deepwiki.com/mcp","headers":[]},
  {"name":"gh_grep","type":"http","url":"https://mcp.grep.app","headers":[]}
]
```

The doctor checks the local package and probes explicitly configured HTTP MCP servers. Missing package files and invalid configuration fail the check. Optional HTTP service outages and failed handshakes produce warnings. Validate actual searches separately.

## Verify the installation

Restart T3 Code after changing providers. Run the appropriate doctor.

```powershell
powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -Check
```

```bash
bash "$HOME/.agents/t3-team/install.sh" --check
```

1. Check the exit code, required tools, rules, hardlinks, proxy path, search package and credential diagnostics. Resolve any failed checks before claiming success.
2. Verify an enabled `acpRegistry_deepseek_harness` with no constraints in the T3 catalog. Use the exact full ID and route-specific options from [SKILL.md](SKILL.md). Confirm `reasoning: low` and `sandbox: read-only` on Kimi or the selected Flash route. Check optional Gemini models with `reasoning: high` and role-appropriate sandbox support. A profile entry alone does not prove the endpoint works.
3. Start a read-only Explorer smoke test with a public query. Verify the mounted `web_search` and `web_fetch` tools with Node.js readFile documentation and a public page. Check actual source URLs and titles. Respect local overrides and approval settings. Check startup latency separately from the first tool call.
4. Report actual successes, skipped routes, missing credentials and any service limits. Distinguish catalog checks from inference and live tool results.

## Optional local MCP alignment

If the user has local MCP servers (e.g., project tooling, database, editor bridges) that should be shared across write-capable providers:
- **Claude Code**: `~/.claude.json` (`mcpServers`)
- **Codex**: `~/.codex/config.toml` (`[mcp_servers.<name>]`), verify with `codex mcp list`
- **Antigravity**: `~/.gemini/config/mcp_config.json` (`mcpServers`).
  - **Windows T3 Code caveat**: T3 Code creates an isolated `~/.t3/userdata/providers/antigravity/<id>/config/mcp_config.json` that is **not** automatically linked to `~/.gemini/config/mcp_config.json`. Run `powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -LinkAntigravityMcp` (outside Antigravity's sandboxed session if blocked) so T3 Code's Antigravity threads share the same MCP config.
  - Keep any `mcp_config.json.bak.*` backups private. They contain the previous per-instance configuration.
  - **Antigravity skill caveat**: Antigravity ignores directory Junctions in `~/.gemini/config/skills/`; always install extra skills as real directories (not Junctions).
