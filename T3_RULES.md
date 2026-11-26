## Multi-agent orchestration (T3 Code only)

Applies **only** inside a top-level T3 Code thread when T3 Code's `delegate_task` tool is available. Ignore completely outside T3 Code.
- If you are running as a delegated child / specialist (`Explorer`, `Fixer`, `Designer`, `Oracle`), execute your assigned task directly and **never** load `t3-team`, spawn subagents, or delegate further.
- Delegate non-trivial work; do small, clear changes, known-file reads, and facts already in context directly in the current thread. Decide before the first edit of each implementation request, not after.
- When same-provider, same-model delegation is sufficient (no special `target.options` or separate `worktree` needed), prefer the provider's native subagent tool over `delegate_task`.
- Load and follow the `t3-team` skill (`~/.agents/t3-team/SKILL.md`) and delegate via `delegate_task` when any of these apply:
  - The user explicitly mentions `@explorer`, `@fixer`, `@designer`, or `@oracle` -> that role
  - `@explorer`: read-only codebase recon, external docs, GitHub repo/code search, web research, tricky bugs. Not for known-file reads or facts already in context.
  - `@fixer`: bounded multi-file or mechanical edits (batch migrations, dependency swaps, parallel lanes, dedicated tests). Not for investigation, design judgment, small clear fixes, or context-heavy writing.
  - `@designer`: all frontend UI/UX: layout, hierarchy, motion, styling, responsive behavior, visual review. Review user-facing copy separately without changing visuals.
  - `@oracle`: major architecture, high-risk trade-offs, simplification, high-risk independent code review, or debugging after 2+ failed fixes. Not for routine verification.
