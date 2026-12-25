# T3 Code Multi-Agent Team (`t3-team`)

Portable T3 Code multi-agent orchestration pack across `DeepSeek Harness`, `Codex`, `Antigravity`, and `Pi` (Gemini cross-driver fallbacks); Claude Code sync is optional.

## Package Contents

- `T3_RULES.md` — The T3 Code orchestration trigger section. The installer injects it between `<!-- t3-team:begin -->` / `<!-- t3-team:end -->` markers into each agent's own global rules file (`CLAUDE.md` / `AGENTS.md` / `GEMINI.md`); the rest of those files is never touched.
- `SKILL.md` — Authoritative role roster (`providerInstanceId`, `model`, `target.options`, `isolation`), routing rules, brief template, and review loop policy.
- `roles/` — Role prompt files (`explorer.md`, `fixer.md`, `designer.md`, `oracle.md`).
- `deepseek-acp-mcp-proxy.mjs` & `deepseek-mcp-servers.json` — ACP stdio proxy injecting external search/doc MCPs (`context7`, `deepwiki`, `gh_grep`, `exa`) into DeepSeek Harness (`@explorer`). Supports optional git-ignored `deepseek-mcp-servers.local.json` overrides, `"disabled": true`, and `DEEPSEEK_DISABLE_MCP`.
- `setup-helper.mjs` — Cross-platform helper used by the installers to verify `deepseek-acp` (`>= 0.14.0`), check MCP reachability, and configure T3 Code `settings.json` (DeepSeek Harness proxy, plus `--no-extensions` `launchArgs` for the `pi` instance). It only edits T3 Code settings; it never modifies `deepseek-acp` or Pi itself.
- `install.ps1` / `install.sh` — One-command installer & doctor for Windows and macOS/Linux (installs/upgrades missing required CLIs + `deepseek-acp >= 0.14.0`, syncs the `t3-team` block into global rules files, creates `SKILL.md` hardlinks, and installs a git `post-merge` hook so `git pull` re-syncs them; Claude Code is optional and only synced when installed).
- `SETUP_WITH_AI.md` — Step-by-step runbook you can hand to any AI assistant on a new machine to finish environment setup, T3 Code `settings.json`, DSH search MCP tuning, and smoke tests.

## Quick Setup via AI (Recommended on a New Machine)

Clone this repo (or copy the folder) to the new machine, then paste this prompt into your AI assistant (Claude / Codex / Antigravity / T3 Code):

```text
请阅读 ~/.agents/t3-team/SETUP_WITH_AI.md，按里面的步骤帮我检查并补全本机的 T3 Code 多 Agent 环境（缺失 CLI、deepseek-acp、T3 Code 的 DeepSeek Harness 代理与搜索 MCP 配置、硬链接校验和冒烟测试）。
```

## Roles

The primary targets and difficulty matrix in `SKILL.md` define each role's provider, model, options, and isolation. For a permanent customization, keep both tables and the final retry targets consistent. After an editor replaces the file, rerun the installer with `-SkipInstall` or `--skip-install` to refresh the hardlinks.

- `@explorer` (`roles/explorer.md`): Read-only external docs, GitHub repo/code search, web research (`context7`, `deepwiki`, `gh_grep`, `exa`), and broad unfamiliar codebase recon.
- `@fixer` (`roles/fixer.md`): Bounded, well-defined implementation & tests.
- `@designer` (`roles/designer.md`): Frontend UI/UX design, layout, styling, motion, visual review.
- `@oracle` (`roles/oracle.md`): Architecture, hard debugging, independent code review (escalation).

Each subtask starts from its role's Standard settings and can use Simple, Complex, or Exceptional settings based on scope, risk, and validation needs. The matrix in `SKILL.md` maps each tier to a primary model and effort. Explicit user overrides take priority. If focused validation still fails after two applied fixes for the same issue, a read-only `@oracle` diagnosis must yield an actionable finding before the third and final fix.

## Failover & Fallback

Defined in `SKILL.md` ("Same-Driver Failover" and "Cross-Driver Fallback"):

- **Slow startup** — When the current turn needs a delegated result and a compatible spare account exists, the orchestrator checks the initial 45-second wait result once. If the provider is still starting with no pending input, approval, or child runs, it can request cancellation. It switches accounts only after cancellation is confirmed. If confirmation never arrives, the task remains unresolved. The wait includes queue time. Running tasks have no 45-second execution limit. This check does not monitor native or asynchronous tasks or trigger Pi.
- **Same-driver multi-account rotation**: when a role's provider account fails (quota, rate limit, auth expired, session failed to start, repeated network errors), the orchestrator switches to another logged-in instance of the **same** provider (e.g. `antigravity` -> `antigravity_2`). The pool is derived at runtime from `orchestrator_capabilities` (same `driverKind`, `canRunChildTask: true`, no `constraints`); no extra instance names are hardcoded. To add an account, add and sign in to another instance of that provider in T3 Code settings.
- **Cross-driver fallback (explicit list only)**: after all instances of the role's primary driver fail with quota / credit / rate-limit / auth errors, `@fixer` uses `gemini-api/gemini-helium`, `@designer` uses `gemini-api/gemini-4-neon`, and `@oracle` uses `gemini-api/gemini-4-carbon` on `pi`, all with `thinking: high`. For legacy Pi catalogs without Helium, `@fixer` can use Neon with `thinking: high` and report the substitution. A failed Pi dispatch ends the fallback. `@explorer` keeps its DeepSeek Harness route and search MCPs.
- **Pi runs without terminal extensions (orchestrator + fallback ready)**: `install.ps1 -ConfigureT3` / `install.sh --configure-t3` sets T3 Code's `pi` instance `launchArgs` to `--no-extensions` (keeps any extra args you already have and drops obsolete `--no-mcp` / `--no-skills` / `--no-context-files`), so Pi's terminal plugins (e.g. `pi-subagents`) never collide with T3 Code while MCP servers, project `AGENTS.md`, `~/.pi/agent/AGENTS.md` (with the managed `t3-team` block), and `~/.agents/skills/t3-team/SKILL.md` remain available. Terminal `pi` is unaffected. Pi itself and its `gemini-api` (and optional `deepseek-api`) model providers (`~/.pi/agent/models.json`) are machine-local; see `SETUP_WITH_AI.md` §2.5.
- If the Pi catalog is incomplete after a qualifying provider failure, verify the target with a focused Gemini lookup before substituting a legacy model. While the primary driver is exhausted, use each role's own Pi target even for diagnosis and the last retry. Report switches in the final summary. Rotation state is not persisted across threads.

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
2. Run the installer. It automatically checks/installs missing required CLIs (`@openai/codex`, `agy`, `@deepseek-ai/dsh`, `deepseek-acp >= 0.14.0`; `claude` is optional and never forced), links global rules & skills, and installs a `post-merge` git hook:
   - **Windows (PowerShell)**:
     ```powershell
     powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -ConfigureT3
     ```
     - `-ConfigureT3` — also back up and update `~/.t3/userdata/settings.json` for `acpRegistry_deepseek_harness` and `pi` `launchArgs`.
     - `-Check` — read-only doctor (checks Node, required CLIs + optional `claude`, rules blocks, skill hardlinks, `deepseek-acp` version, T3 settings, and search MCP reachability).
     - `-SkipInstall` — refresh rules, hardlinks, and the managed hook without installing CLIs.
     - `-LinkAntigravityMcp` — share the global Antigravity MCP config with isolated instances. Existing independent configs are backed up beside the original as `mcp_config.json.bak.*`. Keep these backups private.
   - **macOS / Linux**:
     ```bash
     bash "$HOME/.agents/t3-team/install.sh" --configure-t3
     ```
     - `--configure-t3` — back up and update `~/.t3/userdata/settings.json`.
     - `--check` — read-only doctor.
     - `--skip-install` — refresh rules, hardlinks, and the managed hook without installing CLIs.
3. Configure providers & DeepSeek credentials in **T3 Code**:
   - First-time DeepSeek setup (never commit secrets to this repo):
     - Run `deepseek-acp --setup` in terminal and paste your DeepSeek API key (writes `DEEPSEEK_API_KEY` to `~/.dsh/.credentials.yaml`; note DSH 0.2+ gives `.credentials.yaml` priority over `DEEPSEEK_API_KEY` env var), **or** set `DEEPSEEK_API_KEY` in T3 Code -> DeepSeek Harness -> Environment.
     - If using a custom endpoint/relay, configure a custom provider in `~/.dsh/deepseek-acp/settings.yaml` (see `SETUP_WITH_AI.md` §2.2) or set `DEEPSEEK_BASE_URL` in T3 Code -> DeepSeek Harness -> Environment.
     - Optional env vars: `DSH_HOME`, `DSH_AGENTS_HOME`, `DEEPSEEK_ACP_BIN`, `DEEPSEEK_DISABLE_MCP`, `DEEPSEEK_ACP_PROMPT_SUGGESTIONS=false` (auto-set by `-ConfigureT3` / `--configure-t3`).
   - Sign in / enable **Codex**, **Antigravity**, and **DeepSeek Harness** in T3 Code (plus **Pi** if you want Gemini cross-driver fallbacks; **Claude** is optional), then restart T3 Code.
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
- `~/.pi/agent/AGENTS.md` *(optional — synced only when `pi` CLI or `~/.pi/agent` exists; Pi auto-discovers `~/.agents/skills/t3-team/SKILL.md`)*

**Skill hardlinks** — `SKILL.md` is hardlinked so every provider reads the same file:

- `~/.agents/t3-team/SKILL.md` ->
  - `~/.codex/skills/t3-team/SKILL.md`
  - `~/.agents/skills/t3-team/SKILL.md`
  - `~/.gemini/config/skills/t3-team/SKILL.md`
  - `~/.claude/skills/t3-team/SKILL.md` *(optional — synced only when `claude` CLI or `~/.claude` exists)*

## Regression tests

From the repository root, run `node --test` on Windows and on a Unix host. The tests use temporary homes and synthetic credentials. The HTTP checks exercise JSON and event streams without calling public services. Platform-specific cases run on their corresponding hosts.
