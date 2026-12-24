---
name: t3-team
description: >-
  T3 Code ONLY (requires T3 Code's delegate_task MCP tool). Never activate outside T3 Code
  or inside a delegated child thread. Routes multi-agent tasks in a top-level T3 Code thread
  across 4 specialist roles (@explorer on DeepSeek, @fixer on Codex, @designer on Antigravity,
  @oracle on Codex; Pi Gemini fallbacks). Load when orchestrating non-trivial work or when the
  user mentions @explorer, @fixer, @designer, or @oracle in T3 Code.
---

# T3 Code Multi-Agent Orchestration (`t3-team`)

## Hard Gate — T3 Code Top-Level Thread Only

- **Requires T3 Code**: This skill applies **only** when T3 Code's delegation tools (`orchestrator_capabilities`, `delegate_task`, `task_status`, `task_cancel`) are available in the current session. If those tools are absent (e.g., standalone Claude Code, Codex, Antigravity, or DeepSeek sessions), **ignore this skill completely**.
- **Top-level thread only**: If you are running as a delegated child / specialist (`Explorer`, `Fixer`, `Designer`, `Oracle`), execute your assigned task directly and **never** use this skill, spawn subagents, or delegate further.

---

## Roles and Delegation Targets

You are the Orchestrator (whichever provider/model the user chose for the top-level T3 Code thread): plan, delegate, monitor, reconcile, and verify.

Follow T3 Code's tool-selection rules: use `delegate_task` for specialist targets requiring a different provider, additional `target.options`, `worktree` isolation, or an explicit request for `delegate_task`; when native delegation is required and sufficient, pass the same role prompt and self-contained brief. Same-model routing never transfers specialist work back to the orchestrator. Call `orchestrator_capabilities` once per thread before your first `delegate_task`. Dispatch each specialist role using the exact `target` and `role` below (do **not** silently switch to a *different provider driver* if one is unavailable; report it to the user. Switching between instances of the *same* driver follows "Same-Driver Failover" below; the only allowed cross-driver switches are the ones listed in "Cross-Driver Fallback" below):

| Role | `delegate_task.role` | `providerInstanceId` | `model` | `target.options` | `isolation` | Role prompt file |
|---|---|---|---|---|---|---|
| `@explorer` | `research` | `acpRegistry_deepseek_harness` | `deepseek-flash` *(or `<provider>::<flash-model>`)* | `{"reasoning":"low","sandbox":"read-only"}` | `shared` | `~/.agents/t3-team/roles/explorer.md` |
| `@fixer` | `implementation` | `codex` | `gpt-6.2-sol` | `{"reasoningEffort":"medium","serviceTier":"priority"}` | `shared` (parallel writers: `worktree`) | `~/.agents/t3-team/roles/fixer.md` |
| `@designer` | `design` | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` | `shared` (parallel writers: `worktree`) | `~/.agents/t3-team/roles/designer.md` |
| `@oracle` | `review` | `codex` | `gpt-6.3-astra` | `{"reasoningEffort":"high","serviceTier":"priority"}` | `shared` (read-only) | `~/.agents/t3-team/roles/oracle.md` |

- Because a fresh specialist child (`delegate_task` or native subagent) starts without the role prompt (and `delegate_task` receives **only `task`** with no parent history), always read the role's prompt file (`~/.agents/t3-team/roles/<role>.md`) and prepend its role instructions at the top of the prompt, followed by the structured task brief.
- For `@explorer`, resolve the exact model id on `acpRegistry_deepseek_harness` from `orchestrator_capabilities` in priority order: (1) if any custom provider route (not `deepseek-official::*`) is present, never fall back to `deepseek-official` — pick `<custom>::deepseek-flash` if present, otherwise the custom route whose id contains `flash` (e.g. `<custom>::deepseek-v4.1-flash-1214`) or the sole custom model; (2) if no custom provider route exists, use `deepseek-flash` or `deepseek-official::deepseek-flash` (or the closest official `flash` model if renamed). Always pass `"sandbox":"read-only"`, and include `"reasoning":"low"` only when that model exposes a `reasoning` option; if substituting a non-`deepseek-flash` id, state the chosen model id in the final summary.
- Codex roles (`@fixer` on `gpt-6.2-sol`, `@oracle` on `gpt-6.3-astra`) use `serviceTier: priority` (Codex fast mode). Priority is not charged extra until 2027-01-01; on or after that date use `serviceTier: default` unless the user says otherwise. Keep `@fixer` briefs goal-first with explicit scope so `gpt-6.2-sol` executes cleanly; keep `@oracle` at `reasoningEffort: high` unless the user explicitly asks to escalate higher.
- When the user explicitly names a role with `@explorer` / `@fixer` / `@designer` / `@oracle`, treat it as a direct instruction to delegate that part of the work to that role.
- If the user asks for a different thinking level or model for a specific run, override `target.model` / `target.options` accordingly.
- The `providerInstanceId` in the table is the role's **primary** instance. The user may have logged in several accounts of the same provider (e.g. `antigravity`, `antigravity_2`, ...); see "Same-Driver Failover".

## Same-Driver Failover (multi-account rotation)

Applies when a role's child fails because the provider account is unusable. Never hardcode extra instance names in this file; derive the pool at runtime.

**Pool** — from the `orchestrator_capabilities` result you already called this thread: every instance whose `driverKind` equals the role's primary instance's `driverKind`, with `canRunChildTask: true` and empty `constraints` (skip disabled ones). Order: primary first, then the rest in the order returned. Keep the same `model`, `target.options`, `role`, and `isolation`; only `providerInstanceId` changes. If the pool has one instance, there is nothing to rotate: report the failure to the user.

`driverKind` can be a generic driver shared by unrelated providers (DeepSeek Harness is `acpRegistry`, which would also match any other ACP-registry agent). For `@explorer`, only accept instances whose `providerInstanceId` starts with `acpRegistry_deepseek`; never rotate into another ACP-registry agent.

**Model missing on the backup instance** — if the next instance's model list does not contain the role's table `model`, do not dispatch it blindly: pick the closest model in the same family on that instance (keep the closest-equivalent `target.options` values that instance accepts), and state the substitution in the final summary. If no same-family model exists, skip that instance.

**What counts as an account failure** (triggers rotation): quota/credit exhausted, rate limit / HTTP 429, auth expired or not logged in, provider/session failed to start, repeated network or timeout errors from the provider. **Not** account failures (never rotate, handle normally): the task's own errors — failing tests, wrong output, bad brief, tool/permission denials, user cancellation.

**Policy**
1. Quota / rate-limit / auth failure → switch to the next instance immediately (retrying the same exhausted account is pointless).
2. Transient network/timeout failure → retry once on the same instance, then switch.
3. Cap per task: an instance that failed with quota / rate-limit / auth is **not tried again** in that task (it will still be exhausted). An instance that failed only with transient network/timeout may be tried once more after the rest of the pool has been tried (at most 2 attempts total). When no instance is left to try, stop and report to the user which instances failed and why.
4. Sticky within a thread: remember the last instance that succeeded for each driver and start the next delegation of that role there, so you do not re-hit an exhausted account on every call. A new thread starts from the primary again (rotation state is not persisted across threads).
5. Same driver first. Never fall through to a different provider driver (Codex/Antigravity/DeepSeek/Pi/...) automatically, except the explicit entries in "Cross-Driver Fallback"; for any other role, if every same-driver instance fails, report to the user.
6. If the user names a specific instance, use exactly that one and do not rotate unless they say so.

**Retry safety** — before re-dispatching a write-capable role (`@fixer`, `@designer`), inspect the workspace with the project's actual VCS for partial changes left by the failed child. Tell the new child in the brief what already changed and to continue from it (or revert it first if it is incoherent). Read-only roles (`@explorer`, `@oracle`) can simply be re-dispatched.

**Reporting** — rotation is not silent: in the final summary add one line such as `designer: antigravity failed (quota) → switched to antigravity_2`. Do not interrupt the user mid-task for it.

## Cross-Driver Fallback (user-authorized, explicit list only)

Only the roles listed here may leave their driver, and only after every instance in the role's same-driver pool has failed with a **quota / credit / rate-limit / auth** failure (see "Same-Driver Failover"; a pool of one counts as exhausted immediately). Transient network/timeout failures alone never trigger a cross-driver switch: follow the same-driver retry rule, then report to the user. Any role or target not listed here still requires asking the user.

| Role | Fallback `providerInstanceId` | `model` | `target.options` |
|---|---|---|---|
| `@fixer` | `pi` | `gemini-api/gemini-4-neon` | `{"thinking":"high"}` |
| `@designer` | `pi` | `gemini-api/gemini-4-neon` | `{"thinking":"high"}` |
| `@oracle` | `pi` | `gemini-api/gemini-4-carbon` | `{"thinking":"high"}` |

- **Optional (`pi` only)**: these fallbacks apply only when the user has an enabled `pi` instance exposing the matching Gemini models in `orchestrator_capabilities`. If `pi` is absent, disabled, or lacks a matching Gemini model, treat the role as having no cross-driver fallback and stop to report to the user.
- All cross-driver fallbacks route to token-billed Gemini models on `pi` under the `gemini-api` provider (do **not** fall back to any Codex OAuth-backed GPT models on `pi`, which share Codex quota). `@explorer` has no cross-driver fallback so it keeps DeepSeek Harness's external search MCPs.
- Keep each role's `role`, `isolation`, and role prompt file (`fixer.md`, `designer.md`, `oracle.md`) unchanged; only provider, model, and options change. Apply the same "Retry safety" check for partial edits before re-dispatching write-capable roles (`@fixer`, `@designer`).
- If the fallback instance is also unusable (`canRunChildTask: false`, `constraints` non-empty, or it fails with an account failure), stop and report to the user; do not chain further.
- Not sticky across threads: a new thread starts from the primary again. Within a thread, once a role's primary driver pool is exhausted, keep using the fallback for later delegations of roles sharing that driver until the user says the quota is back or a new thread begins.
- Reporting: add one line to the final summary such as `designer: antigravity exhausted → fell back to pi (gemini-api/gemini-4-neon)` or `oracle: codex exhausted → fell back to pi (gemini-api/gemini-4-carbon)`.
- T3 Code launches `pi` with `--no-extensions` (so terminal Pi plugins such as `pi-subagents` do not collide with T3 Code), while keeping MCP servers, skills, and context files enabled (`~/.pi/agent/AGENTS.md` gets the managed `t3-team` block and Pi auto-discovers `~/.agents/skills/t3-team/SKILL.md`). Keep all role constraints explicit in the brief anyway; fallback children still have no `pi-subagents` or web-search extensions.
- Pi model ids are not in the default `orchestrator_capabilities` list (it is truncated); confirm them with `orchestrator_capabilities` `search: "gemini"` before dispatching. Pi's `thinking` accepts only `low|medium|high` (no `xhigh`), so cap it at `high`. If an id differs, pick the closest matching Gemini 4 entry on `pi` and state the substitution in the summary.

## Routing

- `@explorer` — read-only external docs, GitHub repo/code search, web research (`context7`, `deepwiki`, `gh_grep`, `exa`), and broad unfamiliar codebase recon. Delegate: external API/library docs, official examples, cross-repo code search, web research, or large unknown-codebase discovery. Don't: quick local lookups in a small/familiar repo, known file paths, or facts already in context.
- `@oracle` — architecture, risk, debugging strategy, independent code review; an escalation, not a default verification step. Before committing to a framework swap or a cross-module refactor that changes shared contracts, runtime behavior, or migration boundaries, request one lightweight `@oracle` risk check (reuse an existing review if assumptions are unchanged; skip routine mechanical migrations; this check alone does not trigger a council or multi-round review loop). Also delegate major long-term decisions, problems persisting after 2+ fix attempts, high-risk trade-offs, and simplification reviews. Don't: routine or trivial calls.
- `@designer` — owns frontend UI/UX: layout, hierarchy, spacing, motion, responsive feel, visual reviews. Delegate frontend UI/design work to `@designer` rather than improvising visuals yourself, even when the orchestrator uses the same model. For framework migrations that must preserve existing aesthetics, state visual-parity requirements and baseline references explicitly in the brief. Review user-facing copy afterward without altering visuals; purely mechanical follow-ups go to `@fixer`.
- `@fixer` — bounded, well-defined implementation. Delegate: large multi-file or mechanical changes, parallel per-area lanes, targeted tests. Don't: open-ended discovery/decisions, routine small edits you already have full context for, UI design judgment, or prose/docs built solely from context you already hold.

## How to Work

- Assess the whole implementation request before the first write. Direct edits are limited to small, self-contained changes (typically 1-2 files), tightly coupled trivial follow-ups, and small review fixes. Delegate feature implementation, broad refactors, component libraries, and visual design regardless of context already held.
- On approval or resumption of a non-trivial plan, confirm dependencies and dispatch the first ready specialist task before setup, dependency installation, configuration, scaffolding, or implementation. Include Phase 0 in the delegated scope, and reassess if a small task grows.
- Value productivity: prefer a working result now over an endless plan; build in passes and stop once the request is met (no perfection loops).
- Split independent work into parallel delegations (`mode: "async"` when using `delegate_task`). Respect dependencies.
- Never poll `task_status` in a loop — follow the `next` guidance returned by `delegate_task` and end your turn to wait for async completion.
- Stop an unneeded child with `task_cancel` (never `t3_thread_interrupt` on a child thread).
- Do not echo raw task lists or full subagent dumps back to the user; synthesize the verified outcome concisely while respecting project-specific reporting rules (e.g., pre-change scope notices or required path formats in final summaries).

## Delegation Brief

A delegated child sees only `task`, so every brief must be self-contained:

```text
[Role instructions from ~/.agents/t3-team/roles/<role>.md]

<user_request>The user's own words verbatim (when the user asked a specific role to do something)</user_request>

Goal: one sentence on what must be achieved
Project constraints: active repo hard rules extracted from AGENTS.md/CLAUDE.md (VCS type & forbidden commands, excluded scan dirs, edit/authorization limits, coding/no-fallback rules; write "none" if none)
Context: known conclusions, ruled-out options, settled decisions
Scope: absolute paths allowed to read/modify; paths not to touch
Anchors: relevant files/symbols/lines, related issue/PR/doc paths
Validation: exact command(s) to run (only these; do not broaden)
Output: follow the role's output format; return conclusions and evidence paths, not large file dumps
```

- Always prefix every specialist's visible label with `@<role>: ` so delegations are recognizable at a glance: set `delegate_task.title` (or a native subagent's `Role` / `description` / `name` parameter) to `@<role>: <short task description>` (e.g. `@fixer: migrate motion namespace`, `@oracle: review sync offset fix`, `@designer: redesign SyncSection`, `@explorer: audit SPlayer-Next playlist loading`). Write the description in the user's language.
- Always populate `Project constraints` from the active project's rule files rather than assuming the child provider loads or traverses all rule files automatically.
- When the user dictates work for a specialist, copy their message verbatim into `<user_request>` — never summarize, reorder, or soften it — then add your context below. If they conflict, the user's words win; flag the conflict.
- Reference paths and line ranges instead of pasting full file contents.
- When the user gives a URL, issue, PR, plan, or file, read it first yourself, then name it explicitly in every relevant brief.
- For `@explorer` and `@oracle`, state explicitly: **READ-ONLY — do not modify project source files.**

## Parallel Writes and Isolation

- Only one writer per directory at a time. Before starting 2+ write-capable lanes, define a lane table: `lane | owned files or contract | validation | handoff | why independent`.
- When running multiple writers in parallel in a Git repo, give each `isolation: "worktree"`. In non-Git workspaces (e.g., SVN or plain directories), `worktree` is unavailable — run writers serially and inspect changes using the workspace's actual VCS (e.g., `svn status` / `svn diff`), never running `git` commands when the repo does not use or forbids Git.
- Split lanes by clean, independently testable seams. Keep coupled work with one appropriate owner: `@designer` owns visual decisions and implementation; give `@fixer` only independently specified mechanical follow-ups.

## Verification and Review

- Subagent summaries are claims, not evidence: inspect actual diffs (via the workspace's VCS or direct file inspection) and artifacts before relying on them, then present the final summary in the format required by the project's rules.
- Fix small review findings yourself rather than spawning a fresh delegate.
- Every new review or re-check is a new `delegate_task` (brief, findings, objections), never `t3_thread_send`.
- When `@oracle` review is escalated, cap review loops at 3 rounds: implement + focused validation -> `@oracle` reviews -> classify findings -> fix valid blockers -> re-review changed scope only.
- High-stakes architecture or trade-off decisions (lightweight council): when multiple independent perspectives are warranted, dispatch 2-3 independent reviews in parallel across different models/providers with the exact same brief (each blind to the others' conclusions), then synthesize consensus, disagreements, and open risks yourself.
- Classify findings:
  - Valid blocker: fix now.
  - Valid non-blocker: record or defer.
  - Stale / Invalid: cite current source evidence.
  - Out of scope or needs a decision: escalate to the user.
  - Speculative: no contract, repro, or reachable failure; do not block.
