# T3 Code Multi-Agent Team (`t3-team`)

Portable T3 Code multi-agent orchestration pack across 4 providers (`DeepSeek Harness`, `Codex`, `Antigravity`, `Claude`).

## Package Contents

- `GLOBAL_RULES.md` — Thin universal rules + T3 Code orchestration trigger (hardlinked to all 4 providers).
- `SKILL.md` — Authoritative role roster (`providerInstanceId`, `model`, `target.options`, `isolation`), routing rules, brief template, and review loop policy.
- `roles/` — Role prompt files (`explorer.md`, `fixer.md`, `designer.md`, `oracle.md`).
- `deepseek-acp-mcp-proxy.mjs` & `deepseek-mcp-servers.json` — ACP stdio proxy injecting external research MCPs (`context7`, `deepwiki`, `gh_grep`, `exa`) into DeepSeek Harness (`@explorer`).
- `install.ps1` / `install.sh` — One-command installer for Windows and macOS/Linux.

## Roles

Authoritative `providerInstanceId`, `model`, `target.options`, and `isolation` settings live in `SKILL.md`.

- `@explorer` (`roles/explorer.md`): Read-only external docs, GitHub repo/code search, web research (`context7`, `deepwiki`, `gh_grep`, `exa`), and broad unfamiliar codebase recon.
- `@fixer` (`roles/fixer.md`): Bounded, well-defined implementation & tests.
- `@designer` (`roles/designer.md`): Frontend UI/UX design, layout, styling, motion, visual review.
- `@oracle` (`roles/oracle.md`): Architecture, hard debugging, independent code review (escalation).

## Install on a New Machine

1. Copy or clone this entire folder to the new machine (anywhere, or directly to `~/.agents/t3-team`).
2. Run the installer:
   - **Windows (PowerShell)**:
     ```powershell
     powershell -ExecutionPolicy Bypass -File .\install.ps1
     ```
     *(Optional: pass `-LinkAntigravityMcp` to also hardlink `~/.gemini/config/mcp_config.json` into T3 Code's isolated Antigravity config directory.)*
   - **macOS / Linux**:
     ```bash
     chmod +x ./install.sh && ./install.sh
     ```
3. Configure providers in **T3 Code**:
   - Sign in / enable **Claude**, **Codex**, **Antigravity**, and **DeepSeek Harness**.
   - Install `deepseek-acp` globally (`npm i -g deepseek-acp`).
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
