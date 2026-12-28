# T3 Code Multi-Agent Team (`t3-team`)

T3 Code orchestration for four specialist roles. DeepSeek Harness (DSH) runs research and optional fallback models. The search plugin loads its network clients on first use.

## Quick setup

Use Node.js `^24.22.3 || >=26.13.1` and npm for the current DSH CLI. Install Git, then clone once into your home directory.

```sh
git clone https://github.com/Yueby/t3-team.git "$HOME/.agents/t3-team"
```

On Windows run

```powershell
powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -ConfigureT3
powershell -ExecutionPolicy Bypass -File "$HOME\.agents\t3-team\install.ps1" -Check
```

On macOS or Linux run

```bash
bash "$HOME/.agents/t3-team/install.sh" --configure-t3
bash "$HOME/.agents/t3-team/install.sh" --check
```

Setup installs missing Codex, Antigravity CLI, DSH and `deepseek-acp >= 0.14.0`. Claude Code is optional. Configure the model providers and credentials in [the setup guide](SETUP_WITH_AI.md), restart T3 Code and rerun the check. You can also give this prompt to an assistant on the target machine.

```text
请阅读 ~/.agents/t3-team/SETUP_WITH_AI.md，按步骤安装或升级 t3-team。保留已有配置和密钥，检查 DSH 的 Kimi、DeepSeek Flash 和可选 Gemini 路由，验证只读权限、搜索插件和硬链接。用公开查询实测，区分已验证、缺少凭据和服务限流。不要把密钥写进仓库或聊天。
```

## Roles

| Role | Standard target | Backup |
|---|---|---|
| `@explorer` | DSH `<provider>::kimi-k3.2-flash`, low, read-only | DSH DeepSeek Flash |
| `@fixer` | Codex `gpt-6.2-sol`, medium | DSH `google::gemini-helium` |
| `@designer` | Antigravity `gemini-4-neon`, high | DSH `google::gemini-4-neon` |
| `@oracle` | Codex `gpt-6.3-astra`, high | DSH `google::gemini-4-carbon` |

[SKILL.md](SKILL.md) defines exact dispatch settings, difficulty tiers, account rotation and retries. [Role prompts](roles/) specify each specialist's scope. Verify the live DSH catalog. A configured DeepSeek Flash route can run Explorer without Kimi. Gemini backups require separate model support and use high reasoning.

- **Slow startup** — Each task with a compatible spare account gets one initial 45-second wait, including parallel work and retries. The wait includes queue time. If the task is still starting with no pending input, approval or child runs, the orchestrator can cancel it and switch accounts after cancellation is confirmed. Running tasks have no time limit from this check. Explicit account choices, required async calls and native subagents are exempt. Hosts that serialize calls may delay the next dispatch by up to 45 seconds per initial wait.
- **Same-driver multi-account rotation** applies when a role's provider account fails (quota, rate limit, auth expired, session failed to start, repeated network errors). The orchestrator switches to another logged-in instance of the **same** provider (e.g. `antigravity` -> `antigravity_2`). The pool is derived at runtime from `orchestrator_capabilities` (same `driverKind`, `canRunChildTask: true`, no `constraints`); no extra instance names are hardcoded. To add an account, add and sign in to another instance of that provider in T3 Code settings.
- Model quota, credit, rate-limit or authentication exhaustion can trigger an approved backup. A missing search tool or search service failure stays a research issue.

## Search

The standard install adds [dsh-free-search 1.7.0](https://github.com/DDDMUC/dsh-free-search) under `.runtime/`. T3 Code runs the package's [standalone stdio MCP server](https://github.com/DDDMUC/dsh-free-search/blob/master/docs/mcp.md) through the existing [ACP launcher](deepseek-acp-mcp-proxy.mjs). You do not need a DSH Web profile plugin, a separate search subscription or a DeepSeek search key.

- Explorer tries keyed Exa, then keyed Tavily, then explicit `engine: "auto"`, skipping keyed engines absent from the machine's optional `~/.agents/t3-team/.runtime/search-engines.json` list. With no known keyed engines, Explorer uses only `auto`. Direct `auto` uses keyless Bing followed by DuckDuckGo. Explicit engine choices and disabled services take priority.
- `web_fetch` retrieves a public page. Never send private code, paths, URLs or credentials.
- The launcher starts a local Node process from the installed package. It never downloads the package at session startup. Additional remote servers such as Context7, DeepWiki and GitHub code search are optional.

See [search settings and overrides](SETUP_WITH_AI.md#search) for configuration.

## Upgrading

Run `git pull --ff-only` in the installed checkout. Rerun the configure and check commands above once for this migration. The installer no longer installs, configures or checks Pi. Previous `-NoPi` and `--no-pi` flags are accepted for compatibility. Existing Pi profiles, CLI installations and user files remain untouched. Configure Kimi and optional Gemini on DSH separately. The installer never copies credentials between providers.

Use `-SkipInstall` or `--skip-install` to refresh rules, links and the managed hook without installing CLIs. The configure flag updates the DSH provider with a backup. The check flag runs diagnostics without changing your configuration.

## Managed Rules Blocks & Hardlinks

The installers sync from `~/.agents/t3-team/`. They preserve existing user-owned `post-merge` hooks. If a hook is preserved, run `install.ps1 -SkipInstall` or `bash install.sh --skip-install` after pulling updates. If markers are incomplete, duplicated, or out of order, the installer leaves the affected file unchanged. Repair the markers and rerun the sync.

**Rules blocks** — each agent's own global prompt file is **not** replaced. Only the section between `<!-- t3-team:begin -->` and `<!-- t3-team:end -->` is owned by this pack and is rewritten from `T3_RULES.md` on every install / `git pull`. If a file has no markers yet, the block is appended (an old un-marked `## Multi-agent orchestration (T3 Code only)` section is replaced in place); a missing file is created with just the block. Anything else in these files is yours and is never touched:

- `~/.codex/AGENTS.md`
- `~/.agents/AGENTS.md`
- `~/.gemini/GEMINI.md`
- `~/.claude/CLAUDE.md` *(optional — synced only when `claude` CLI or `~/.claude` exists)*

**Skill hardlinks** — `SKILL.md` is hardlinked so every provider reads the same file:

- `~/.agents/t3-team/SKILL.md` ->
  - `~/.codex/skills/t3-team/SKILL.md`
  - `~/.agents/skills/t3-team/SKILL.md`
  - `~/.gemini/config/skills/t3-team/SKILL.md`
  - `~/.claude/skills/t3-team/SKILL.md` *(optional — synced only when `claude` CLI or `~/.claude` exists)*

## Regression tests

From the repository root, run `node --test` on Windows and on a Unix host. The tests use temporary homes and synthetic credentials. The HTTP checks exercise JSON and event streams without calling public services. Platform-specific cases run on their corresponding hosts.
