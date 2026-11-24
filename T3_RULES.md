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
