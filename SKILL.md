---
name: t3-team
description: >-
  T3 Code ONLY (requires T3 Code's delegate_task MCP tool). Never activate outside T3 Code
  or inside a delegated child thread. Routes multi-agent tasks in a top-level T3 Code thread
  across 4 specialist roles (@explorer, @fixer, @designer, and @oracle). Load when orchestrating non-trivial work or when the
  user mentions @explorer, @fixer, @designer, or @oracle in T3 Code.
---

# T3 Code Multi-Agent Orchestration (`t3-team`)

## T3 Code Top-Level Threads Only

Use this skill only in a top-level T3 Code thread with `orchestrator_capabilities`, `delegate_task`, `task_status`, and `task_cancel`. Delegated specialists execute their assigned work directly without loading this skill or delegating further.

## Roles and Delegation Targets

Follow T3 Code's tool-selection rules. Use native delegation when required and sufficient, including for same-model specialists. Use `delegate_task` for a different provider, additional `target.options`, `worktree` isolation, or an explicit request for that tool. Call `orchestrator_capabilities` once per thread before your first `delegate_task`. The table lists Standard primary targets. Apply the difficulty matrix and failover rules below.

| Role | `delegate_task.role` | `providerInstanceId` | Standard `model` | Standard `target.options` | `isolation` | Role prompt file |
|---|---|---|---|---|---|---|
| `@explorer` | `research` | `acpRegistry_deepseek_harness` | `<provider>::kimi-k3.2-flash` | `{"reasoning":"low","sandbox":"read-only"}` | `shared` | `~/.agents/t3-team/roles/explorer.md` |
| `@fixer` | `implementation` | `codex` | `gpt-6.2-sol` | `{"reasoningEffort":"medium","serviceTier":"priority"}` | `shared` (parallel writers: `worktree`) | `~/.agents/t3-team/roles/fixer.md` |
| `@designer` | `design` | `antigravity` | `gemini-4-neon` | `{"thought_level":"high"}` | `shared` (parallel writers: `worktree`) | `~/.agents/t3-team/roles/designer.md` |
| `@oracle` | `review` | `codex` | `gpt-6.3-astra` | `{"reasoningEffort":"high","serviceTier":"priority"}` | `shared` (read-only) | `~/.agents/t3-team/roles/oracle.md` |

- **Explorer on DeepSeek Harness (DSH)** requires an enabled `acpRegistry_deepseek_harness` with `canRunChildTask: true`, empty constraints, and support for `sandbox: "read-only"`. Resolve `<provider>` from the live DSH catalog by matching the model part after `::` exactly to `kimi-k3.2-flash`. Honor explicit full IDs first, otherwise prefer `kimi-api::kimi-k3.2-flash`, then a sole exact match. Ask on ties and reuse the choice in the thread. A truncated catalog cannot establish uniqueness or absence. Pass the full ID verbatim as `target.model` and the DSH instance as `providerInstanceId`.
- Codex roles use `serviceTier: priority` until 2027-01-01. On or after that date use `serviceTier: default` unless the user says otherwise.
- Honor user-pinned models, effort, and accounts on every dispatch, including retries and failover. If a pinned target or option cannot be verified or used, stop and report it.

### Difficulty per subtask

After choosing the role and scope, assess each subtask before dispatch. Consider brief clarity, coupling, risk, reasoning depth, validation difficulty, and prior failed fixes. File count alone cannot determine a tier.

- **Simple** — Clear, reversible work with a known answer or change, little coupling, and a direct check.
- **Standard (default)** — A bounded brief with routine investigation or implementation and focused validation.
- **Complex** — Significant ambiguity, coupled behavior, or multiple plausible causes that require deeper reasoning or broader validation.
- **Exceptional** — High-impact changes to shared contracts, hard-to-validate outcomes, or persistent failures that warrant the strongest approved primary target.

| Role (primary model and effort option) | Simple | Standard (default) | Complex | Exceptional |
|---|---|---|---|---|
| `@explorer` (`<provider>::kimi-k3.2-flash`, `reasoning`) | `low` | `low` | `high` | `max` |
| `@fixer` (`gpt-6.2-sol`, `reasoningEffort`) | `low` | `medium` | `high` | `gpt-6.3-astra` / `high` |
| `@designer` (`gemini-4-neon`, `thought_level`) | `gemini-helium` / `low` | `high` | `xhigh` | `xhigh` |
| `@oracle` (`gpt-6.3-astra`, `reasoningEffort`) | `medium` | `high` | `xhigh` | `max` |

- Use Simple Designer only for scoped changes with a clear visual target, such as spacing, token changes or implementing a specified breakpoint. Start at Standard or higher for original design or visual judgment. After a Simple fix fails validation, the next tier is `gemini-4-neon` / `high` under the retry rules below.
- Apply the tier only to the indicated model and effort option. Preserve the role, prompt, isolation, read-only constraints, service-tier rules, and provider routing, including native versus `delegate_task`. Never select `ultra` or `persistent` automatically.
- Verify the target against the thread's capabilities before dispatch, including retries. If automatic effort is unsupported, use the nearest supported lower effort on the same model (`low < medium < high < xhigh < max`) and disclose it. Stop and report an unavailable target or effort unless a documented failover or the custom DSH effort exception applies.

## Same-Driver Failover (multi-account rotation)

Build the rotation pool from `orchestrator_capabilities`. Use enabled instances with the primary's `driverKind`, `canRunChildTask: true`, empty `constraints`, and support for the selected model and options. Because DSH shares the generic `acpRegistry` driver, require a verified DeepSeek Harness instance offering the exact target. Start with the primary, then use the returned order. On rotation change only `providerInstanceId`. Skip rotation for a user-pinned instance unless the user authorizes it.

### Slow startup

1. Choose the mode per dispatch, including parallel work, background tasks, retries, and rotations. With an untried compatible spare, use one startup check with `mode: "wait"` and `timeoutMs: 45000` even if other work is ready. Exempt user-pinned instances, required async dispatches (including explicit async requests and host requirements), and native dispatches. Default independent work without a compatible spare to `mode: "async"`. The wait includes queue time and sets no execution limit on running tasks.
2. Consider replacement only on that wait's return with **all** of `waitTimedOut: true`, `status: "starting"`, `workState: "working"`, `hasPendingQuestion: false`, `pendingApproval: null`, and `hasPendingChildRuns: false`. Follow the host's `next`. Never infer a stall from silence, a missing model name, or elapsed time alone. Leave queued, running, waiting, and ambiguous states alone.
3. If replacement is allowed and a compatible spare remains, request `task_cancel` once for the original task ID. Record the ID, reason, and attempted instances. Only a confirmed `cancelled` result for this startup cancellation permits rotation. On `cancel_requested`, report that cancellation is pending and follow `next`. Read `task_status` only on a completion wake. Without confirmation, do not redispatch or poll. If completion won the race, use its result. Never retry a user cancellation.
4. After confirmation, apply **Retry safety** before any write retry. Reuse the brief, role, model, options and isolation on the next compatible instance with a fresh task ID. Skip the stalled instance for this task and report the switch. A slow start alone never counts as a failed fix, triggers cross-driver fallback, or justifies cancelling the last eligible instance.

### Account failures

- Rotate on quota, credit, rate-limit (HTTP 429), auth, or provider/session startup failure. For a transient provider network or timeout error, retry once on that instance before rotating. Handle failing tests, wrong output, bad briefs, tool or permission denials, and user cancellations separately from account failures.
- Within the thread, reuse the last successful instance for the role and skip exhausted accounts until access is restored. Track exhaustion by full model ID on DSH. Reset rotation state in a new thread.
- When the pool is exhausted, use only an eligible "Cross-Driver Fallback". Otherwise stop and report which instances failed and why. Summarize any rotation in the final report with the failed instance, reason, and replacement.

**Retry safety** — before re-dispatching a write-capable role (`@fixer`, `@designer`), inspect the workspace with the project's actual VCS for partial changes left by the failed child. Tell the new child in the brief what already changed and to continue from it (or revert it first if it is incoherent). Read-only roles (`@explorer`, `@oracle`) can simply be re-dispatched.

## Cross-Driver Fallback (user-authorized, explicit list only)

Switch only after every eligible account for the primary target fails with a **quota / credit / rate-limit / auth** error (one account counts), or under the Explorer exceptions below. A slow start, transient network error, timeout, incorrect answer, permission denial or cancellation alone never triggers a cross-driver switch. Respect explicit model, effort and account pins.

| Role | Fallback `providerInstanceId` | `model` | `target.options` |
|---|---|---|---|
| `@explorer` | `acpRegistry_deepseek_harness` | `deepseek-flash` | `{"reasoning":"low","sandbox":"read-only"}` |
| `@fixer` | `acpRegistry_deepseek_harness` | `google::gemini-helium` | `{"reasoning":"high","sandbox":"workspace-write"}` |
| `@designer` | `acpRegistry_deepseek_harness` | `google::gemini-4-neon` | `{"reasoning":"high","sandbox":"workspace-write"}` |
| `@oracle` | `acpRegistry_deepseek_harness` | `google::gemini-4-carbon` | `{"reasoning":"high","sandbox":"read-only"}` |

- **Explorer exceptions** apply on DSH. Use Flash when the catalog confirms no usable Kimi route or Kimi exhausts eligible accounts as described above. Missing tools and search service errors do not exhaust an account. Let Explorer handle search recovery and report gaps without duplicating searches or redispatching for search failures.
- **Flash selection**: prefer `<custom>::deepseek-flash`, then a versioned custom DeepSeek Flash ID such as `<custom>::deepseek-v4.1-flash-1214`. Ask on ties. Never infer a DeepSeek route from a generic `flash` substring or a sole unrelated model. If only unrelated custom models exist, ask before using an official account. Otherwise use the advertised `deepseek-flash` or `deepseek-official::deepseek-flash` when configured. Preserve Explorer's tier and read-only sandbox. Omit `reasoning` only when a custom Explorer route lacks the option and effort is unpinned.
- **Verify DSH backups**: require the enabled DSH instance, child support, empty constraints, full model ID and exact supported options. For a read-only brief use `sandbox: "read-only"` even on a writer role. Never exceed host or user permissions. After a provider error, if needed, use one targeted `orchestrator_capabilities` search for `gemini` or `flash` and cache it. A filtered list cannot establish the absence of unrelated routes. If verification fails, stop and report.
- **Legacy Fixer** uses `google::gemini-4-neon` only when a complete Gemini catalog confirms Helium is absent. Gemini backups use token-billed models at high reasoning.
- Preserve the role, isolation and prompt. Apply "Retry safety" before re-dispatching writers. Never chain fallbacks. Report the failed target, reason and exact replacement or remaining failure.

## Routing

- Delegate the requested work to any role the user explicitly names.
- `@explorer` handles read-only external docs, GitHub repo/code search, web research, and broad unfamiliar codebase recon. Include only user-specified pins and exclusions as engine settings in the brief. Explorer discovers configured engines on its execution machine. Keep known-file reads, facts already in context, and quick familiar local lookups in the parent.
- `@oracle` handles architecture, major trade-offs, simplification, persistent bugs, and independent code review. Before a framework swap or cross-module refactor that changes shared contracts, runtime behavior, or migration boundaries, get one lightweight risk check or reuse a review with unchanged assumptions. Routine mechanical migrations can skip this check. Use a council only when independent perspectives are warranted.
- `@designer` owns frontend UI/UX, including layout, hierarchy, motion, responsiveness, and visual review. For migrations with visual parity requirements, provide the reference and what must match. Review copy afterward without altering visuals.
- `@fixer` handles bounded implementation, independent implementation lanes, mechanical follow-ups, and targeted tests. Keep routine small edits and writing based on context already available in the parent.

## How to Work

- Assess the full request before writing. Handle small, self-contained changes (typically 1–2 files), trivial follow-ups, and small review fixes directly. Delegate feature implementation, broad refactors, component libraries, and visual design. Reassess small work if it grows.
- After plan approval or resumption, confirm dependencies and dispatch the first ready specialist before setup, dependency installation, configuration, scaffolding, or implementation. Include required setup in the specialist's scope.
- Run independent roles in parallel. Choose each dispatch mode under "Slow startup" before batching. Send required async jobs first, then run eligible startup waits concurrently where supported or issue the bounded waits sequentially. After each result, apply the startup policy, follow `next`, and continue ready work.
- Follow `next` for active children and end the turn when no independent work remains. Never poll or start watchers. Stop unneeded children only with `task_cancel`.

## Delegation Brief

Read the matching role prompt and put it first in the specialist's prompt, including for native delegation. `delegate_task` passes only `task`. Follow the role prompt with a self-contained brief covering:

- **Goal** — the outcome to deliver. When the user directs a specialist, quote their instructions verbatim and flag any conflict with the brief. The user's instructions take precedence.
- **Scope and constraints** — allowed paths and actions, relevant rules from active project instruction files, and applicable user and host limits. Mark Explorer and Oracle briefs **READ-ONLY** and enforce the read-only sandbox on DSH. Respect host approvals without raising permissions to bypass them.
- **Validation** — focused checks or commands the specialist should run. Include relevant context, settled decisions, and links or file references where they help. The specialist can read provided materials first. Verify the relevant evidence before relying on the result.

Use `@<role>: <short task description>` for `delegate_task.title` or the native equivalent. Write the description in the user's language.

## Parallel Writes and Isolation

- Assign parallel writers distinct, independently testable scope, a validation check, and a handoff where needed. Keep coupled work with one owner and allow only one writer per directory at a time.
- Give each parallel Git writer `isolation: "worktree"`. In other workspaces, run writers serially and use the workspace's actual VCS or inspect the files directly. Respect project restrictions on VCS commands.

## Verification and Review

- Inspect relevant diffs and artifacts yourself. Summarize verified outcomes and evidence in the project's required format.
- Fix confirmed blockers and handle small review fixes directly. Record or defer non-blockers, resolve disputed findings against current evidence, and raise out-of-scope decisions with the user. Speculation without a contract, reproduction, or reachable failure does not block work.
- Start each review or re-check with a fresh `delegate_task`, including the brief, prior findings, and objections as relevant. Cap escalated `@oracle` review at 3 rounds and re-review only changed scope after focused validation.
- For a high-stakes decision that warrants a council, dispatch 2–3 independent reviews in parallel across different models or providers. Give each reviewer the same brief and keep their conclusions private from one another. Synthesize consensus, disagreements, and open risks yourself.

### Retries after a failed fix

- Count an attempt for the same issue only when a fix was applied and focused validation still fails on that issue. Handle infrastructure, permissions, quota, brief problems, and cancellation under their own rules. Cap the issue at three fix rounds, including the original attempt, across all agents.
- After the first failure, retry with the correct role one tier higher. If already at the highest available setting or the next tier yields the same effective target, retry only with new evidence supporting a different fix. Otherwise stop and report the blocker.
- After the second failure, require a read-only `@oracle` diagnosis. Give it the prior fixes, validation failures, and findings. With an actionable diagnosis, allow one final targeted attempt by the correct owner. On primary drivers use Oracle `high` or `xhigh`, Fixer `gpt-6.3-astra` at `high` for implementation, and Designer `gemini-4-neon` at `xhigh` for visual work. For each exhausted driver, keep the corresponding role's DSH Gemini fallback at `high` instead, including the diagnosis. Explicit overrides still apply and switching drivers never resets the attempt count.
- Before each write retry, apply "Retry safety" and include the relevant diff, prior findings, and focused validation in the brief. Stop and report if the diagnosis is unactionable or the final attempt fails.
