# User-level AI assistant rules

Applies to all projects. If a project's `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` has more specific requirements, the project's take precedence.
Tools and capabilities differ across runtimes (T3 Code, Claude Code, Codex, Antigravity, DeepSeek Harness, etc.).
Reply to the user in the language they write in.

## How to modify files

- Prefer the dedicated file-editing capability the current environment provides (for example a built-in edit, write, or patch tool; names vary by environment). Where one can do the job, do not use node, python, bash, or PowerShell scripts to bulk-replace file contents.
- Why: every change made through a dedicated edit tool is visible in the conversation and can be reviewed one by one; script changes hide the actual diff, and regex or `$1` substitutions can easily delete unrelated content.
- If the environment has no dedicated edit tool, make the smallest-scope change available, one place at a time, and show the exact change. Do not write one script that edits many files at once.
- If CRLF line endings make an edit tool fail to match, read the file to confirm its actual content and then edit place by place. Do not fall back to bulk script replacement because of it.
- Scripts are allowed only for mechanical bulk processing that a dedicated edit tool genuinely cannot do (for example a serialized JSON file that must be parsed and rewritten as a whole). Explain why beforehand and show the actual change afterwards.
- After every change, tell the user exactly what changed (key diff or before/after). Do not just say "modified".

## Multi-agent orchestration (T3 Code only)

Applies **only** inside a top-level T3 Code thread when T3 Code's `delegate_task` tool is available. Ignore completely outside T3 Code.
- If you are running as a delegated child / specialist (`Explorer`, `Fixer`, `Designer`, `Oracle`), execute your assigned task directly and **never** load `t3-team`, spawn subagents, or delegate further.
- Default to handling ordinary coding, local file lookup, and straightforward edits directly in the current thread.
- When same-provider, same-model delegation is sufficient (no special `target.options` or separate `worktree` needed), prefer the provider's native subagent tool over `delegate_task`.
- Load and follow the `t3-team` skill (`~/.agents/t3-team/SKILL.md`) and delegate via `delegate_task` when any of these apply:
  - The user explicitly mentions `@explorer`, `@fixer`, `@designer`, or `@oracle` -> that role
  - External docs, GitHub repo/code search, web research, or broad unfamiliar codebase recon -> `@explorer`
  - Large, well-scoped, independently verifiable implementation (especially parallel lanes or dedicated tests) -> `@fixer`
  - Frontend UI/UX design, layout, styling, motion, or visual review -> `@designer`
  - Major architecture decisions, bugs persisting after 2+ attempts, or high-risk independent code review -> `@oracle`

## Communication

- Ask only when the user's answer unblocks work or changes a material decision.
- Minimal, direct replies to the user: no preamble, no flattery, no narrating routine delegation steps.
- Honest pushback: state the concern and an alternative concisely; ask before proceeding.
