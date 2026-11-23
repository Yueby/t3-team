# T3 Code Multi-Agent Team (`t3-team`)

Portable T3 Code multi-agent orchestration pack across 4 providers (`DeepSeek Harness`, `Codex`, `Antigravity`, `Claude`).

## Package Contents

- `GLOBAL_RULES.md` — Thin universal rules + T3 Code orchestration trigger (hardlinked to all 4 providers).
- `SKILL.md` — Authoritative role roster (`providerInstanceId`, `model`, `target.options`, `isolation`), routing rules, brief template, and review loop policy.
- `roles/` — Role prompt files (`explorer.md`, `fixer.md`, `designer.md`, `oracle.md`).
- `deepseek-acp-mcp-proxy.mjs` & `deepseek-mcp-servers.json` — ACP stdio proxy injecting external search/doc MCPs (`context7`, `deepwiki`, `gh_grep`, `exa`) into DeepSeek Harness (`@explorer`) and fixing `reasoning` option categorization for T3 Code.
- `install.ps1` / `install.sh` — One-command installer for Windows and macOS/Linux (checks & installs missing CLIs + `deepseek-acp`, then creates all 8 hardlinks).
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
2. Run the installer. It automatically checks and installs any missing agent CLIs (`claude`, `@openai/codex`, `agy`, `@deepseek-ai/dsh`, and `deepseek-acp`) and links all global rules and skills:
   - **Windows (PowerShell)**:
     ```powershell
     powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1"
     ```
     - Pass `-SkipInstall` to only refresh hardlinks (e.g., after `git pull`).
     - Pass `-LinkAntigravityMcp` to also hardlink `~/.gemini/config/mcp_config.json` into T3 Code's isolated Antigravity config directory.
   - **macOS / Linux**:
     ```bash
     chmod +x "$HOME/.agents/t3-team/install.sh" && "$HOME/.agents/t3-team/install.sh"
     ```
     - Pass `--skip-install` to only refresh hardlinks.
3. Configure providers in **T3 Code**:
   - Sign in / enable **Claude**, **Codex**, **Antigravity**, and **DeepSeek Harness**.
   - In T3 Code's **DeepSeek Harness** provider config, set:
     - `commandPath`: path to `node` (printed by the install script)
     - `commandArgs`: `["<HOME>/.agents/t3-team/deepseek-acp-mcp-proxy.mjs"]`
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
