# T3 Code Multi-Agent Team (`t3-team`)

Portable T3 Code multi-agent orchestration pack with Pi Kimi for Explorer, DeepSeek Harness for fallback and search, Codex for Fixer and Oracle, and Antigravity for Designer. Claude Code sync and Pi Gemini fallbacks are optional.

## Package Contents

- `T3_RULES.md` — The T3 Code orchestration trigger section. The installer injects it between `<!-- t3-team:begin -->` / `<!-- t3-team:end -->` markers into each agent's own global rules file (`CLAUDE.md` / `AGENTS.md` / `GEMINI.md`); the rest of those files is never touched.
- `SKILL.md` — Authoritative role roster (`providerInstanceId`, `model`, `target.options`, `isolation`), routing rules, brief template, and review loop policy.
- `roles/` — Role prompt files (`explorer.md`, `fixer.md`, `designer.md`, `oracle.md`).
- `deepseek-acp-mcp-proxy.mjs` & `deepseek-mcp-servers.json` — ACP stdio proxy injecting external search/doc MCPs (`context7`, `deepwiki`, `gh_grep`, `exa`) into DeepSeek Harness (`@explorer`). Supports optional git-ignored `deepseek-mcp-servers.local.json` overrides, `"disabled": true`, and `DEEPSEEK_DISABLE_MCP`.
- `setup-helper.mjs` — Verifies `deepseek-acp` and MCP reachability, configures the T3 Code DSH proxy and Pi launch arguments, and adds missing Kimi configuration to Pi's local model catalog.
- `install.ps1` / `install.sh` — One-command installer & doctor for Windows and macOS/Linux (installs/upgrades missing required CLIs + `deepseek-acp >= 0.14.0`, syncs the `t3-team` block into global rules files, creates `SKILL.md` hardlinks, and installs a git `post-merge` hook so `git pull` re-syncs them; Claude Code is optional and only synced when installed).
- `SETUP_WITH_AI.md` — Step-by-step runbook you can hand to any AI assistant on a new machine to finish environment setup, T3 Code `settings.json`, DSH search MCP tuning, and smoke tests.

## Quick Setup via AI (Recommended on a New Machine)

Clone this repo (or copy the folder) to the new machine, then paste this prompt into your AI assistant (Claude / Codex / Antigravity / T3 Code):

```text
请阅读 ~/.agents/t3-team/SETUP_WITH_AI.md，按步骤检查并补全本机 T3 Code 多 Agent 环境。配置 DeepSeek Harness 和搜索 MCP。使用 Pi 时识别 kimi-k3.2-flash，按需加载三个搜索插件，验证权限与检索。若我选择不用 Pi，跳过 Pi 安装与配置，直接验证 DSH。检查硬链接并实测已选路由。
```

## Roles

The primary targets and difficulty matrix in `SKILL.md` define each role's provider, model, options, and isolation. For a permanent customization, keep both tables and the final retry targets consistent. After an editor replaces the file, rerun the installer with `-SkipInstall` or `--skip-install` to refresh the hardlinks.

- `@explorer` (`roles/explorer.md`): Read-only codebase and external research on Pi with `<provider>/kimi-k3.2-flash` and `thinking: low` by default. Prefer a matching `kimi-api`, otherwise use the sole exact match. If several other providers offer it, ask which full ID to use.
- `@fixer` (`roles/fixer.md`): Bounded, well-defined implementation & tests.
- `@designer` (`roles/designer.md`): Frontend UI/UX design, layout, styling, motion, visual review.
- `@oracle` (`roles/oracle.md`): Architecture, hard debugging, independent code review (escalation).

Each subtask starts from its role's Standard settings and can use Simple, Complex, or Exceptional settings based on scope, risk, and validation needs. The matrix in `SKILL.md` maps each tier to a primary model and effort. Explicit user overrides take priority. If focused validation still fails after two applied fixes for the same issue, a read-only `@oracle` diagnosis must yield an actionable finding before the third and final fix.

## Failover & Fallback

Defined in `SKILL.md` ("Same-Driver Failover" and "Cross-Driver Fallback"):

- **Slow startup** — Each task with a compatible spare account gets one initial 45-second wait, including parallel work and retries. The wait includes queue time. If the task is still starting with no pending input, approval or child runs, the orchestrator can cancel it and switch accounts after cancellation is confirmed. Running tasks have no time limit from this check. Explicit account choices, required async calls and native subagents are exempt. Hosts that serialize calls may delay the next dispatch by up to 45 seconds per initial wait.
- **Same-driver multi-account rotation**: when a role's provider account fails (quota, rate limit, auth expired, session failed to start, repeated network errors), the orchestrator switches to another logged-in instance of the **same** provider (e.g. `antigravity` -> `antigravity_2`). The pool is derived at runtime from `orchestrator_capabilities` (same `driverKind`, `canRunChildTask: true`, no `constraints`); no extra instance names are hardcoded. To add an account, add and sign in to another instance of that provider in T3 Code settings.
- **Explorer fallback**: use DeepSeek Harness Flash with `sandbox: "read-only"` when Pi Kimi is unavailable or all eligible accounts fail with quota, credit, rate-limit or auth errors. Prefer the configured custom Flash route. Slow startup and transient errors alone never trigger this switch.
- **Search** — T3 starts Pi with `--no-extensions` and explicit `-e` paths for installed search packages only. The installer leaves terminal Pi settings alone. If a tool is missing, rate-limited or cannot retrieve usable content, hand only the unresolved lookup to DSH. The same upstream service may still be rate-limited there.
- **Permissions** — Pi Explorer uses `runtimeMode: "inherit"`. It follows a read-only brief but can inherit full access, including writes. A supervised parent can still require approvals. Choose DSH with `sandbox: "read-only"` for enforced isolation.
- **Gemini fallbacks**: after quota, credit, rate-limit or auth exhaustion, Fixer uses `gemini-api/gemini-helium`, Designer uses `gemini-api/gemini-4-neon` and Oracle uses `gemini-api/gemini-4-carbon` on Pi with `thinking: high`. Fixer may use Neon when a complete catalog confirms Helium is absent. A failed fallback ends the attempt. Report switches and reset rotation state on new threads.

## Upgrade an existing installation

The post-merge hook syncs prompts and hardlinks with `-SkipInstall`. To migrate an existing Explorer, follow step 2 below once with `-ConfigureT3` or `--configure-t3`. Keep DSH enabled. Any Pi provider already serving `kimi-k3.2-flash` can keep its name, endpoint and key variable. For ambiguous matches, select an existing provider with `T3_TEAM_KIMI_PROVIDER` for setup and doctor checks. Confirm the full ID in T3 Code when prompted.

**Using DSH without Pi** — Add `-NoPi` on Windows or `--no-pi` on macOS/Linux to install, configure and check commands. The managed update hook remembers that choice. Existing Pi settings are left untouched. Disable Pi in T3 or explicitly exclude it from delegation if it is already available. DSH runs Explorer with its own search MCPs. Gemini fallbacks require Pi. For Kimi on DSH, verify the exact `<provider>::kimi-k3.2-flash` and read-only support in the T3 catalog before selecting it. A Pi model entry does not configure DSH.

| Optional Pi package | Explorer tools |
|---|---|
| `pi-web-access` | `web_search`, `fetch_content` |
| `@dreki-gg/pi-context7` | Library resolution and documentation |
| `@ff-labs/pi-fff` | `fffind`, `ffgrep` in tools-only mode |

See [setup and live checks](SETUP_WITH_AI.md#25-pi-kimi-for-explorer) to install any missing packages. Rerun configuration after adding or removing packages. Setup manages `-e <absolute path>` entries matching these three Pi npm entry points and removes stale paths. Use `--extension` for an explicit path you want to keep across profile changes.

## Install on a New Machine

Prerequisite: Node.js `>= 24.22.3` LTS (or `>= 26.13.1`) recommended (`@deepseek-ai/dsh@0.3+` requires `^24.22.3 || >= 26.13.1`; `deepseek-acp` requires `>= 22.19.0`).

1. Clone this repository to `~/.agents/t3-team` (or anywhere else — the installer copies into `~/.agents/t3-team` automatically):
   - **Windows (PowerShell)**:
     ```powershell
     git clone https://github.com/Yueby/t3-team.git "$HOME\.agents\t3-team"
     ```
   - **macOS / Linux**:
     ```bash
     git clone https://github.com/Yueby/t3-team.git "$HOME/.agents/t3-team"
     ```
2. For a new `kimi-api` provider, set `KIMI_BASE_URL` to a trusted OpenAI-compatible API base URL serving `kimi-k3.2-flash` before running the installer (see `SETUP_WITH_AI.md` section 2.5). Already configured providers keep their endpoint and authentication. The installer checks and installs missing `@openai/codex`, `agy`, `@earendil-works/pi-coding-agent`, `@deepseek-ai/dsh` and `deepseek-acp >= 0.14.0`, syncs rules and skills, and installs a `post-merge` hook. Claude remains optional.
   - **Windows (PowerShell)**:
     ```powershell
     powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -ConfigureT3
     ```
     - `-ConfigureT3` — back up and configure T3 Code for DSH and Pi, then add the missing Kimi model to the local Pi catalog.
     - `-NoPi` — skip Pi installation, configuration, rules and checks.
     - `-Check` — read-only doctor (checks Node, required CLIs + optional `claude`, rules blocks, skill hardlinks, `deepseek-acp` version, T3 settings, and search MCP reachability).
     - `-SkipInstall` — refresh rules, hardlinks, and the managed hook without installing CLIs.
     - `-LinkAntigravityMcp` — share the global Antigravity MCP config with isolated instances. Existing independent configs are backed up beside the original as `mcp_config.json.bak.*`. Keep these backups private.
   - **macOS / Linux**:
     ```bash
     bash "$HOME/.agents/t3-team/install.sh" --configure-t3
     ```
     - `--configure-t3` — configure T3 Code and Pi Kimi as on Windows.
     - `--no-pi` — skip Pi installation, configuration, rules and checks.
     - `--check` — read-only doctor.
     - `--skip-install` — refresh rules, hardlinks, and the managed hook without installing CLIs.
3. Configure providers in **T3 Code**:
   - For a new Pi provider, supply `KIMI_API_KEY` through Pi's sensitive environment or the environment inherited by T3 Code. Keep keys out of the repo. Rerun the installer with the configure flag if you supplied the endpoint later. Verify `pi --no-extensions --list-models kimi-k3.2-flash` and perform both live checks in `SETUP_WITH_AI.md`.
   - First-time DeepSeek setup (never commit secrets to this repo):
     - Run `deepseek-acp --setup` in terminal and paste your DeepSeek API key (writes `DEEPSEEK_API_KEY` to `~/.dsh/.credentials.yaml`; note DSH 0.2+ gives `.credentials.yaml` priority over `DEEPSEEK_API_KEY` env var), **or** set `DEEPSEEK_API_KEY` in T3 Code -> DeepSeek Harness -> Environment.
     - If using a custom endpoint/relay, configure a custom provider in `~/.dsh/deepseek-acp/settings.yaml` (see `SETUP_WITH_AI.md` §2.2) or set `DEEPSEEK_BASE_URL` in T3 Code -> DeepSeek Harness -> Environment.
     - Optional env vars: `DSH_HOME`, `DSH_AGENTS_HOME`, `DEEPSEEK_ACP_BIN`, `DEEPSEEK_DISABLE_MCP`, `DEEPSEEK_ACP_PROMPT_SUGGESTIONS=false` (auto-set by `-ConfigureT3` / `--configure-t3`).
   - Enable **Codex**, **Antigravity**, **DeepSeek Harness** and, if selected, **Pi**. Sign in where needed, then restart T3 Code.
   - If you didn't pass `-ConfigureT3` / `--configure-t3`, set T3 Code's **DeepSeek Harness** `commandPath` / `commandArgs` to the values printed by the installer.
4. *(Optional)* Per-machine search MCP overrides: create git-ignored `~/.agents/t3-team/deepseek-mcp-servers.local.json` to add private/API-key MCPs or disable a base entry (`[{ "name": "exa", "disabled": true }]`). You can also set `DEEPSEEK_DISABLE_MCP=exa,deepwiki`.
5. *(Optional)* Configure any local project MCPs (e.g. project tooling, database, editor bridges) per provider:
   - Claude Code: `~/.claude.json` (`mcpServers`)
   - Codex: `~/.codex/config.toml` (`[mcp_servers.<name>]`)
   - Antigravity: `~/.gemini/config/mcp_config.json` (plus run `install.ps1 -LinkAntigravityMcp` on Windows so T3 Code's Antigravity instance shares it)

## Managed Rules Blocks & Hardlinks

The installers sync from `~/.agents/t3-team/`. They preserve existing user-owned `post-merge` hooks. If a hook is preserved, run `install.ps1 -SkipInstall` or `bash install.sh --skip-install` after pulling updates. If markers are incomplete, duplicated, or out of order, the installer leaves the affected file unchanged. Repair the markers and rerun the sync.

**Rules blocks** — each agent's own global prompt file is **not** replaced. Only the section between `<!-- t3-team:begin -->` and `<!-- t3-team:end -->` is owned by this pack and is rewritten from `T3_RULES.md` on every install / `git pull`. If a file has no markers yet, the block is appended (an old un-marked `## Multi-agent orchestration (T3 Code only)` section is replaced in place); a missing file is created with just the block. Anything else in these files is yours and is never touched:

- `~/.codex/AGENTS.md`
- `~/.agents/AGENTS.md`
- `~/.gemini/GEMINI.md`
- `~/.claude/CLAUDE.md` *(optional — synced only when `claude` CLI or `~/.claude` exists)*
- `~/.pi/agent/AGENTS.md` (Pi discovers `~/.agents/skills/t3-team/SKILL.md`)

**Skill hardlinks** — `SKILL.md` is hardlinked so every provider reads the same file:

- `~/.agents/t3-team/SKILL.md` ->
  - `~/.codex/skills/t3-team/SKILL.md`
  - `~/.agents/skills/t3-team/SKILL.md`
  - `~/.gemini/config/skills/t3-team/SKILL.md`
  - `~/.claude/skills/t3-team/SKILL.md` *(optional — synced only when `claude` CLI or `~/.claude` exists)*

## Regression tests

From the repository root, run `node --test` on Windows and on a Unix host. The tests use temporary homes and synthetic credentials. The HTTP checks exercise JSON and event streams without calling public services. Platform-specific cases run on their corresponding hosts.
