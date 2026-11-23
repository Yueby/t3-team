# T3 Code Multi-Agent Team (`t3-team`)

Portable T3 Code multi-agent orchestration pack across 4 providers (`DeepSeek Harness`, `Codex`, `Antigravity`, `Claude`).

## Package Contents

- `GLOBAL_RULES.md` — Thin universal rules + T3 Code orchestration trigger (hardlinked to all 4 providers).
- `SKILL.md` — Authoritative role roster (`providerInstanceId`, `model`, `target.options`, `isolation`), routing rules, brief template, and review loop policy.
- `roles/` — Role prompt files (`explorer.md`, `fixer.md`, `designer.md`, `oracle.md`).
- `deepseek-acp-mcp-proxy.mjs` & `deepseek-mcp-servers.json` — ACP stdio proxy injecting external search/doc MCPs (`context7`, `deepwiki`, `gh_grep`, `exa`) into DeepSeek Harness (`@explorer`) and fixing `reasoning` option categorization (`model` -> `thought_level`) on the wire. Supports optional git-ignored `deepseek-mcp-servers.local.json` overrides, `"disabled": true`, and `DEEPSEEK_DISABLE_MCP`.
- `patch-deepseek-acp.mjs` — Cross-platform helper used by the installers to idempotently patch the upstream `deepseek-acp/lib/config/options.js` bug (`REASONING_OPTION` `category: 'model'` -> `'thought_level'`), check MCP reachability, and optionally configure T3 Code `settings.json`.
- `install.ps1` / `install.sh` — One-command installer & doctor for Windows and macOS/Linux (installs missing CLIs + `deepseek-acp`, patches `deepseek-acp`, creates all 8 hardlinks, and installs a git `post-merge` hook so `git pull` never silently breaks hardlinks).
- `SETUP_WITH_AI.md` — Step-by-step runbook you can hand to any AI assistant on a new machine to finish environment setup, T3 Code `settings.json`, DSH search MCP tuning, and smoke tests.

## Quick Setup via AI (Recommended on a New Machine)

Clone this repo (or copy the folder) to the new machine, then paste this prompt into your AI assistant (Claude / Codex / Antigravity / T3 Code):

```text
请阅读 ~/.agents/t3-team/SETUP_WITH_AI.md，按里面的步骤帮我检查并补全本机的 T3 Code 多 Agent 环境（缺失 CLI、deepseek-acp、T3 Code 的 DeepSeek Harness 代理与搜索 MCP 配置、硬链接校验和冒烟测试）。
```

## Roles

Authoritative `providerInstanceId`, `model`, `target.options`, and `isolation` settings live in `SKILL.md`.

- `@explorer` (`roles/explorer.md`): Read-only external docs, GitHub repo/code search, web research (`context7`, `deepwiki`, `gh_grep`, `exa`), and broad unfamiliar codebase recon.
- `@fixer` (`roles/fixer.md`): Bounded, well-defined implementation & tests.
- `@designer` (`roles/designer.md`): Frontend UI/UX design, layout, styling, motion, visual review.
- `@oracle` (`roles/oracle.md`): Architecture, hard debugging, independent code review (escalation).

## Install on a New Machine

Prerequisite: Node.js `>= 22.19.0` (required by `deepseek-acp`).

1. Clone or copy this repository to `~/.agents/t3-team` (or anywhere else — the installer copies into `~/.agents/t3-team` automatically):
   ```powershell
   gh repo clone Yueby/t3-team "$HOME\.agents\t3-team"
   ```
2. Run the installer. It automatically checks/installs any missing CLIs (`claude`, `@openai/codex`, `agy`, `@deepseek-ai/dsh`, `deepseek-acp`), patches `deepseek-acp`'s `options.js` bug, links all global rules & skills, and installs a `post-merge` git hook:
   - **Windows (PowerShell)**:
     ```powershell
     powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1"
     ```
     - `-ConfigureT3` — also back up and update `~/.t3/userdata/settings.json` for `acpRegistry_deepseek_harness`.
     - `-Check` — read-only doctor (checks Node, 5 CLIs, 8 hardlinks, `deepseek-acp` patch, T3 settings, and search MCP reachability).
     - `-SkipInstall` — only refresh hardlinks (auto-run on `git pull` via `post-merge` hook).
     - `-LinkAntigravityMcp` — also hardlink `~/.gemini/config/mcp_config.json` into T3 Code's isolated Antigravity config directory.
   - **macOS / Linux**:
     ```bash
     chmod +x "$HOME/.agents/t3-team/install.sh" && "$HOME/.agents/t3-team/install.sh"
     ```
     - `--configure-t3` — back up and update `~/.t3/userdata/settings.json`.
     - `--check` — read-only doctor.
     - `--skip-install` — only refresh hardlinks.
3. Configure providers & DSH env vars in **T3 Code**:
   - Sign in / enable **Claude**, **Codex**, **Antigravity**, and **DeepSeek Harness**.
   - If you didn't pass `-ConfigureT3` / `--configure-t3`, set T3 Code's **DeepSeek Harness** `commandPath` / `commandArgs` to the values printed by the installer.
   - Configure DeepSeek credentials & endpoint (never commit secrets to this repo):
     - Run `deepseek-acp --setup` (writes `DEEPSEEK_API_KEY` to `~/.dsh/.credentials.yaml`; note DSH 0.2 gives `.credentials.yaml` priority over `DEEPSEEK_API_KEY` env var), **or** set `DEEPSEEK_API_KEY` in T3 Code -> DeepSeek Harness -> Environment.
     - If using a custom endpoint/relay, set `DEEPSEEK_BASE_URL` in T3 Code -> DeepSeek Harness -> Environment.
     - Optional env vars: `DSH_HOME`, `DSH_AGENTS_HOME`, `DEEPSEEK_ACP_BIN`, `DEEPSEEK_DISABLE_MCP`.
4. *(Optional)* Per-machine search MCP overrides: create git-ignored `~/.agents/t3-team/deepseek-mcp-servers.local.json` to add private/API-key MCPs or disable a base entry (`[{ "name": "exa", "disabled": true }]`). You can also set `DEEPSEEK_DISABLE_MCP=exa,deepwiki`.
4. *(Optional)* Configure any local project MCPs (e.g., `cocos-mcp-gateway`) per provider:
   - Claude Code: `~/.claude.json` (`mcpServers`)
   - Codex: `~/.codex/config.toml` (`[mcp_servers.<name>]`)
   - Antigravity: `~/.gemini/config/mcp_config.json` (plus run `install.ps1 -LinkAntigravityMcp` on Windows so T3 Code's Antigravity instance shares it)

## Managed Hardlinks

`install.ps1` / `install.sh` keeps one single source of truth in `~/.agents/t3-team/` (backing up any differing existing file before linking):

- `~/.agents/t3-team/GLOBAL_RULES.md` ->
  - `~/.claude/CLAUDE.md`
  - `~/.codex/AGENTS.md`
  - `~/.agents/AGENTS.md`
  - `~/.gemini/GEMINI.md`
- `~/.agents/t3-team/SKILL.md` ->
  - `~/.claude/skills/t3-team/SKILL.md`
  - `~/.codex/skills/t3-team/SKILL.md`
  - `~/.agents/skills/t3-team/SKILL.md`
  - `~/.gemini/config/skills/t3-team/SKILL.md`
