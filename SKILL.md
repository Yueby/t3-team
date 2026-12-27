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

Follow T3 Code's tool-selection rules: use `delegate_task` for specialist targets requiring a different provider, additional `target.options`, `worktree` isolation, or an explicit request for `delegate_task`; when native delegation is required and sufficient, pass the same role prompt and self-contained brief. Same-model routing never transfers specialist work back to the orchestrator. Call `orchestrator_capabilities` once per thread before your first `delegate_task`. The table gives each role's Standard primary target. Use the difficulty matrix below for automatic adjustments. Report unavailable providers and follow the failover rules below for any automatic rotation or fallback.

| Role | `delegate_task.role` | `providerInstanceId` | Standard `model` | Standard `target.options` | `isolation` | Role prompt file |
|---|---|---|---|---|---|---|
| `@explorer` | `research` | `acpRegistry_deepseek_harness` | `deepseek-flash` *(or `<provider>::<flash-model>`)* | `{"reasoning":"low","sandbox":"read-only"}` | `shared` | `~/.agents/t3-team/roles/explorer.md` |
| `@fixer` | `implementation` | `codex` | `gpt-6.2-sol` | `{"reasoningEffort":"medium","serviceTier":"priority"}` | `shared` (parallel writers: `worktree`) | `~/.agents/t3-team/roles/fixer.md` |
| `@designer` | `design` | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` | `shared` (parallel writers: `worktree`) | `~/.agents/t3-team/roles/designer.md` |
| `@oracle` | `review` | `codex` | `gpt-6.3-astra` | `{"reasoningEffort":"high","serviceTier":"priority"}` | `shared` (read-only) | `~/.agents/t3-team/roles/oracle.md` |

- Because a fresh specialist child (`delegate_task` or native subagent) starts without the role prompt (and `delegate_task` receives **only `task`** with no parent history), always read the role's prompt file (`~/.agents/t3-team/roles/<role>.md`) and prepend its role instructions at the top of the prompt, followed by the structured task brief.
- For `@explorer`, resolve the exact model id on `acpRegistry_deepseek_harness` from `orchestrator_capabilities` in priority order: (1) if any custom provider route (not `deepseek-official::*`) is present, never fall back to `deepseek-official` — pick `<custom>::deepseek-flash` if present, otherwise the custom route whose id contains `flash` (e.g. `<custom>::deepseek-v4.1-flash-1214`) or the sole custom model; (2) if no custom provider route exists, use `deepseek-flash` or `deepseek-official::deepseek-flash` (or the closest official `flash` model if renamed). Always pass `"sandbox":"read-only"`. For a custom Flash route without a `reasoning` option, omit that option when selecting effort automatically. If substituting a non-`deepseek-flash` id, state the chosen model id in the final summary.
- Codex roles use `serviceTier: priority` (Codex fast mode) until 2027-01-01, when priority pricing changes. On or after that date use `serviceTier: default` unless the user says otherwise. Keep `@fixer` briefs goal-first with explicit scope.
- When the user explicitly names a role with `@explorer` / `@fixer` / `@designer` / `@oracle`, treat it as a direct instruction to delegate that part of the work to that role.
- Explicit user model and effort overrides take priority on every dispatch, including retries and failover. If the requested setting is unsupported or its support cannot be verified, stop and report it.
- The `providerInstanceId` in the table is the role's **primary** instance. The user may have logged in several accounts of the same provider (e.g. `antigravity`, `antigravity_2`, ...); see "Same-Driver Failover".

### Difficulty per subtask

After choosing the role and scope, assess each subtask before dispatch. Consider brief clarity, coupling, risk, reasoning depth, validation difficulty, and prior failed fixes. File count alone cannot determine a tier.

- **Simple** — Clear, reversible work with a known answer or change, little coupling, and a direct check.
- **Standard (default)** — A bounded brief with routine investigation or implementation and focused validation.
- **Complex** — Significant ambiguity, coupled behavior, or multiple plausible causes that require deeper reasoning or broader validation.
- **Exceptional** — High-impact changes to shared contracts, hard-to-validate outcomes, or persistent failures that warrant the strongest approved primary target.

| Role (primary model and effort option) | Simple | Standard (default) | Complex | Exceptional |
|---|---|---|---|---|
| `@explorer` (resolved Flash, `reasoning`) | `low` | `low` | `high` | `max` |
| `@fixer` (`gpt-6.2-sol`, `reasoningEffort`) | `low` | `medium` | `high` | `gpt-6.3-astra` / `high` |
| `@designer` (`gemini-4-neon`, `thought_level`) | `medium` | `high` | `xhigh` | `xhigh` |
| `@oracle` (`gpt-6.3-astra`, `reasoningEffort`) | `medium` | `high` | `xhigh` | `max` |

- Apply the tier only to the indicated model and effort option. Preserve the role, prompt, isolation, read-only constraints, service-tier rules, and provider routing, including native versus `delegate_task`. Never select `ultra` or `persistent` automatically.
- Apply explicit user constraints first. Check whether the role's primary driver is already exhausted under "Cross-Driver Fallback". If so, select that role's verified Pi target, including for retries. Otherwise use the primary matrix and verify the selected model against the thread's capabilities before choosing native or `delegate_task` routing. If that model is unavailable, stop and report it. For an unsupported automatic effort, use the nearest supported lower effort on that same model (`low < medium < high < xhigh < max`) and disclose it. If none is available, stop and report, except for the custom Flash omission above.

## Same-Driver Failover (multi-account rotation)

Applies to provider failures and confirmed startup cancellations below. Never hardcode extra instance names in this file; derive the pool at runtime.

**Pool** — from the `orchestrator_capabilities` result you already called this thread: every instance whose `driverKind` equals the role's primary instance's `driverKind`, with `canRunChildTask: true` and empty `constraints` (skip disabled ones). Order: primary first, then the rest in the order returned. Keep the same `model`, `target.options`, `role`, and `isolation`; only `providerInstanceId` changes. If the pool has one instance, there is nothing to rotate: report the failure to the user.

`driverKind` can be a generic driver shared by unrelated providers (DeepSeek Harness is `acpRegistry`, which would also match any other ACP-registry agent). For `@explorer`, only accept instances whose `providerInstanceId` starts with `acpRegistry_deepseek`; never rotate into another ACP-registry agent.

**Selected target unavailable on the backup instance** — skip instances that cannot run the already selected model and options, including the effort chosen for the subtask. If no eligible instance remains, report the failure and apply the cross-driver trigger only if its requirements are met.

**Slow startup (one check per eligible dispatch)**

1. Choose the mode for each `delegate_task` dispatch before batching. Check every role, including parallel work, background tasks, retries, and rotations. When an untried same-driver account supports the selected model and options, the initial startup result is needed this turn. Use `mode: "wait"` with `timeoutMs: 45000` even if other work is ready. Respect user-pinned instances, explicit async requests, and host requirements. For independent work without a compatible spare, default to `mode: "async"`. Required async and native dispatches have no startup check. The wait includes queue time and sets no execution limit on running tasks.
2. Consider replacement only on that wait's return with **all** of `waitTimedOut: true`, `status: "starting"`, `workState: "working"`, `hasPendingQuestion: false`, `pendingApproval: null`, and `hasPendingChildRuns: false`. Follow the host's `next`. Never infer a stall from silence, a missing model name, or elapsed time alone. Leave queued, running, waiting, and ambiguous states alone.
3. If replacement is allowed and a compatible spare remains, request `task_cancel` once for the original task ID. Record the ID, reason, and attempted instances. Only a confirmed `cancelled` result for this startup cancellation permits rotation. On `cancel_requested`, report that cancellation is pending and follow `next`. Read `task_status` only on a completion wake. Without confirmation, do not redispatch or poll. If completion won the race, use its result. Never retry a user cancellation.
4. After confirmation, apply **Retry safety** before any write retry. Reuse the brief, role, model, options and isolation on the next compatible instance with a fresh task ID. Skip the stalled instance for this task and report the switch. A slow start alone never counts as a failed fix, triggers Pi, or justifies cancelling the last eligible instance.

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
| `@fixer` | `pi` | `gemini-api/gemini-helium` | `{"thinking":"high"}` |
| `@designer` | `pi` | `gemini-api/gemini-4-neon` | `{"thinking":"high"}` |
| `@oracle` | `pi` | `gemini-api/gemini-4-carbon` | `{"thinking":"high"}` |

- **Verify Pi after an eligible provider error**: reuse the thread's capabilities. If the Pi list was truncated and the target ID or its options cannot be verified, run one targeted `orchestrator_capabilities` lookup with `search: "gemini"` after the error. Cache the result alongside the primary catalog. Require an enabled `pi` with `canRunChildTask: true`, empty constraints and the exact model ID supporting `thinking: high`. If verification fails, stop and report.
- **Legacy `@fixer` catalog**: select `gemini-api/gemini-4-neon` only when a complete Pi catalog or complete Gemini search confirms that `gemini-api/gemini-helium` is absent. A truncated list cannot establish absence. Report the substitution in the final summary.
- Pi uses the approved `thinking: high` setting. Difficulty and failed validation never trigger or escalate a Pi fallback. Honor explicit user overrides and report when they prevent use of the approved fallback.
- All cross-driver fallbacks route to token-billed Gemini models on `pi` under the `gemini-api` provider (do **not** fall back to any Codex OAuth-backed GPT models on `pi`, which share Codex quota). `@explorer` has no cross-driver fallback so it keeps DeepSeek Harness's external search MCPs.
- Keep each role's `role`, `isolation`, and role prompt file (`fixer.md`, `designer.md`, `oracle.md`) unchanged; only provider, model, and options change. Apply the same "Retry safety" check for partial edits before re-dispatching write-capable roles (`@fixer`, `@designer`).
- If the fallback instance is unusable (`canRunChildTask: false` or `constraints` non-empty) or the fallback dispatch fails, stop and report to the user. Do not try another Pi model.
- A new thread starts from the primary again. Within a thread, remember which primary driver pool is exhausted until the user says the quota is back. For each subsequent delegation on that driver, use the requested role's own fallback from the table.
- Reporting: add one line to the final summary such as `designer: antigravity exhausted → fell back to pi (gemini-api/gemini-4-neon)` or `oracle: codex exhausted → fell back to pi (gemini-api/gemini-4-carbon)`.
- T3 Code launches `pi` with `--no-extensions` (so terminal Pi plugins such as `pi-subagents` do not collide with T3 Code), while keeping MCP servers, skills, and context files enabled (`~/.pi/agent/AGENTS.md` gets the managed `t3-team` block and Pi auto-discovers `~/.agents/skills/t3-team/SKILL.md`). Keep all role constraints explicit in the brief anyway; fallback children still have no `pi-subagents` or web-search extensions.

## Routing

- `@explorer` — read-only external docs, GitHub repo/code search, web research (`context7`, `deepwiki`, `gh_grep`, `exa`), and broad unfamiliar codebase recon. Delegate: external API/library docs, official examples, cross-repo code search, web research, or large unknown-codebase discovery. Don't: quick local lookups in a small/familiar repo, known file paths, or facts already in context.
- `@oracle` — architecture, risk, debugging strategy, and independent code review. Before committing to a framework swap or a cross-module refactor that changes shared contracts, runtime behavior, or migration boundaries, request one lightweight `@oracle` risk check (reuse an existing review if assumptions are unchanged; skip routine mechanical migrations; this check alone does not trigger a council or multi-round review loop). Also delegate major long-term decisions, high-risk trade-offs, simplification reviews, and persistent issues under "Retries after a failed fix". Skip routine or trivial calls.
- `@designer` — owns frontend UI/UX: layout, hierarchy, spacing, motion, responsive feel, visual reviews. Delegate frontend UI/design work to `@designer` rather than improvising visuals yourself, even when the orchestrator uses the same model. For framework migrations that must preserve existing aesthetics, state visual-parity requirements and baseline references explicitly in the brief. Review user-facing copy afterward without altering visuals; purely mechanical follow-ups go to `@fixer`.
- `@fixer` — bounded, well-defined implementation. Delegate: large multi-file or mechanical changes, parallel per-area lanes, targeted tests. Don't: open-ended discovery/decisions, routine small edits you already have full context for, UI design judgment, or prose/docs built solely from context you already hold.

## How to Work

- Assess the whole implementation request before the first write. Direct edits are limited to small, self-contained changes (typically 1-2 files), tightly coupled trivial follow-ups, and small review fixes. Delegate feature implementation, broad refactors, component libraries, and visual design regardless of context already held.
- On approval or resumption of a non-trivial plan, confirm dependencies and dispatch the first ready specialist task before setup, dependency installation, configuration, scaffolding, or implementation. Include Phase 0 in the delegated scope, and reassess if a small task grows.
- Value productivity: prefer a working result now over an endless plan; build in passes and stop once the request is met (no perfection loops).
- Respect dependencies. Choose each dispatch mode under "Slow startup" before batching. Dispatch ready jobs that require async first, then issue independent eligible initial waits concurrently if the host supports concurrent calls. Otherwise, issue bounded initial waits sequentially. After each result, apply "Slow startup" as eligible, follow `next`, and resume remaining ready work.
- Never poll running delegates or use startup watchers. A wait timeout leaves the child active. Follow `next` and end your turn when no independent work remains.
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

### Retries after a failed fix

- Count an attempt for the same issue only when a fix was applied and focused validation still fails on that issue. Handle infrastructure, permissions, quota, brief problems, and cancellation under their own rules. Cap the issue at three fix rounds, including the original attempt, across all agents.
- After the first failure, retry with the correct role one tier higher. If already at the highest available setting or the next tier yields the same effective target, retry only with new evidence supporting a different fix. Otherwise stop and report the blocker.
- After the second failure, require a read-only `@oracle` diagnosis. Give it the prior fixes, validation failures, and findings. With an actionable diagnosis, allow one final targeted attempt by the correct owner. On primary drivers use Oracle `high` or `xhigh`, Fixer `gpt-6.3-astra` at `high` for implementation, and Designer `gemini-4-neon` at `xhigh` for visual work. For each exhausted driver, keep the corresponding role's Pi fallback at `high` instead, including the diagnosis. Explicit overrides still apply and switching drivers never resets the attempt count.
- Before each write retry, apply "Retry safety" and include the relevant diff, prior findings, and focused validation in the brief. Stop and report if the diagnosis is unactionable or the final attempt fails.
