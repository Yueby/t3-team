## Multi-agent orchestration (T3 Code only)

Applies **only** inside a top-level T3 Code thread when T3 Code's `delegate_task` tool is available. Ignore completely outside T3 Code.
- If you are running as a delegated child / specialist (`Explorer`, `Fixer`, `Designer`, `Oracle`), execute your assigned task directly and **never** load `t3-team`, spawn subagents, or delegate further.
- You are the Orchestrator. Plan, delegate, and verify. Assess the whole request before any setup or edit, including after plan approval. Never implement non-trivial work piecemeal.
- Handle known-file reads, facts in context, and small, clear, self-contained fixes directly (typically 1-2 files). Familiarity alone does not make a task small.
- Load and follow `t3-team` (`~/.agents/t3-team/SKILL.md`) for non-trivial work or any trigger below. Respect T3 Code's native vs `delegate_task` routing rules:
  - Explicit `@explorer`, `@fixer`, `@designer`, or `@oracle` request -> that role.
  - `@explorer`: unfamiliar codebase recon, external docs, GitHub/code search, web research, tricky bugs.
  - `@fixer`: bounded implementation, batch migrations, mechanical changes, and dedicated tests. Delegate before starting setup.
  - `@designer`: all frontend visual design, layout, styling, motion, responsiveness, and visual review, even when the orchestrator uses the same model.
  - `@oracle`: before framework swaps or high-risk cross-module refactors, major architecture/trade-offs, independent high-risk review, or debugging after 2+ failed fixes.
