# CI gate ownership

Every PR runs workflow validation, lint (including Knip unused-code and `scripts/` Python dead-code checks),
renderer type checking/build/bundle budgets, Electron compilation, unit tests, and Presentation Studio tests.
Documentation-only and website-only PRs keep these baseline checks. They do not run install, memory,
enterprise toolchain, or channel-runtime smoke jobs. Unknown paths never skip the baseline. Unit tests run
as two shards of one `test` job; `ci-gate` still requires that job to succeed.

`scripts/ci/gates/policy.ts` owns expensive-check selection:

| Change                                                                                                      | Additional PR checks                                                        |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Dependencies, patches, build/configuration, workflows, scripts, bundled runtimes, Skills/MCPs, main process | Memory regression. Linux and Windows install run on tags, manual dispatch, and release workflows |
| Renderer services, hooks, store, application entry points, cowork UI, shared conversation components        | Memory regression                                                           |
| Other renderer UI, styles, documentation, website                                                           | None                                                                        |

The planner uses the full Git merge-base diff, with NUL-separated paths and rename
detection disabled. Deleted paths and both sides of renames participate. Invalid SHAs
or diff failures stop the planner; no API pagination or 300-file filter limit applies.

`ci-gate` always runs and rejects failed, cancelled, missing, or unexpectedly skipped required
jobs. Path-owned checks (channel runtime smoke, Python runtime containment, installer preview,
browser preview) run as conditional jobs inside CI. Browser preview runs when the renderer, shared
contracts, or `scripts/preview` change. Linux and Windows install workflows remain reusable/manual
workflows. The parent CI owns concurrency cancellation and exposes `ci-gate` as the sole required
GitHub check for pull requests.

## Release and nightly checks

Tag releases (`release.yml`) require green `ci-gate` and `release-preflight.yml` attestation,
then build signed Windows (`build-windows-release.yml`) and macOS (`build-inference-editions.yml`)
Velopack packages in parallel and publish all beta feeds under `/v2/velopack/<channel>/`.
Stable promotion is manual via `promote.yml` (no rebuild). See [RELEASING.md](../RELEASING.md).

**Packaging PR gate (`greenfield-packaging-pr.yml`):** pull requests touching packaging
definitions (`scripts/packaging/**`, `src/main/toolchains/**`, `src/main/updater/**`,
`scripts/build-windows.cjs`, `scripts/build-macos.cjs`, etc.) run deterministic L2 seed,
L1 staging, and real `vpk 1.3.39-g8d2844f` pack smoke tests on `windows-latest` and `macos-latest`.
A dependent Windows job also exercises real cold install, standalone Setup upgrade, HTTP delta
update, and native uninstall with L2/L3 preservation checks. Manual full unsigned matrix
verification runs via **workflow_dispatch** on `build-platforms.yml`.

Nightly uses the same memory scenario with additional MemLab analysis. Main pushes
repeat baseline checks without duplicate installation jobs.

After this workflow is available on main, use **CI → Run workflow** on a selected branch
to force all expensive checks. Individual Linux/Windows manual workflows remain available.
Manual checks supplement the PR checks; they do not replace the PR merge-commit check.

## Windows PR latency

PR installation checks retain installer and feed integrity, cold install, standalone Setup
upgrade, HTTP delta update and native uninstall. The lifecycle driver retains JSON reports,
screenshots and installer logs, and verifies file content identity, clean-PATH toolchain startup,
L2 cleanup and L3 user-data preservation.

PRs only restore packaging caches; they do not archive and upload them after testing.
Monday's Windows build (02:23 UTC) and manual builds on main save missing cache entries
after all installation checks succeed. Other branches never write the shared cache.
The restore/save paths and key match; frozen dependency installation still runs on a
cache hit. Before the first successful main warmup, PRs can run cold. A cache miss
affects speed only and does not skip installation or verification.

The reference Windows job in run 33942412961 took 22m11s: compression qualification
was 3m28s and cache saving was 3m50s (662 MB compressed cache, mostly local archiving
time). The next-run acceptance target is under 17 minutes with every retained gate
passing. Record restore time and cache hit/miss alongside the final duration; a single
run is directional evidence, not a median/P95 claim. If the target is missed, report
the miss and investigate the measured bottleneck without relaxing installation tests.

## Required-check rollout and measurement

The default branch requires `ci-gate` from GitHub Actions (app ID 15368), with the branch up to
date before merging. The `ci-gate` job aggregates every baseline and path-selected job via
`scripts/ci/gates/verify.ts`. Lint also runs Knip, Python dead-code (scripts/), and a 2 MiB
source line-limit gate (1000 lines; shrinking-only baseline for legacy files), and a diff-only
binary size gate with an explicit asset allowlist. Do not require conditional platform jobs
directly on branch protection.

Default-branch PRs require **`ci-gate` only**; formal GitHub approval is **not** required (see [DEVOPS.md](../DEVOPS.md)). Review threads are not a merge blocker on the default branch. Force-push and branch deletion remain disallowed; CI has no administrator bypass for those rules.

See [DEVOPS.md](../DEVOPS.md) for PR titles, descriptions, bug-fix evidence and the
[team Project](https://github.com/orgs/rongxinzy/projects/2) for owners and status.

The lint job checks all workflows with actionlint 1.7.12 before installing application
dependencies. Its Linux binary is verified against a pinned SHA-256. This validates
workflow syntax, expressions, reusable-workflow inputs and job dependencies; ShellCheck
is not enabled by this gate.

## Security audit operation

Weekly/manual Security Scan audits the root `bun.lock` using Bun 1.4.0. It audits
every tracked nested Skill package and other child projects with npm lockfiles in
isolated report directories. Existing locks are copied unchanged; lockless Skills
resolve a fresh dependency graph with lifecycle scripts disabled. Their reports are
labelled `unlocked-resolution` and are not evidence of the exact graph in a shipped
installer. Root development dependencies are included because build tools and some
bundled runtime dependencies live there.

High/critical findings and audit/registry failures return nonzero. All child projects
are attempted even if one fails; JSON reports, stderr, copied locks and a summary TSV
are uploaded on failure as well as success. Artifact retention is three days, matching
the repository's effective Actions retention setting. A red audit with valid findings
requires vulnerability triage; it must not be silenced with an unconditional success.
Known vulnerability remediation is separate from repairing the scanning mechanism.
This full scheduled scan is not an additional heavy PR gate.

Reproduce child audits with `bash scripts/ci/audit-npm-projects.sh /tmp/npm-audit-report`.

## Latency measurement

Before the October 16, 2026 dead-code and gate streamlining, successful PR CI runs on
main (for example run 38931409654) took about 330 seconds wall clock. The critical path
was `test` (about 218 seconds across two shards after `electron-compile`) plus
`ci-gate` (about 8 seconds). Baseline jobs (`lint`, former standalone `knip`,
`bundle-budget`, `electron-compile`) ran in parallel and were not on the critical path.
Removing the standalone `pr-metadata` and `knip` jobs saves one runner bootstrap each
(typically 10–20 seconds of queue plus checkout per job) without weakening gates: Knip
and Python dead-code checks now run inside `lint`.

These are measured samples, not a performance guarantee. Sharding and TypeScript
cache hits change the critical path; a cold TypeScript cache still pays for one
full Electron compile on each shard.

Compare one week before/after, separately for ordinary and packaging/lifecycle PRs:

- PR ready-for-merge median/P95 and queue versus execution time.
- Expensive jobs selected, skipped, failed, and cancelled; runner minutes per PR.
- Candidate failures attributable to checks deferred from PR, and resulting rework.

Initial target: ordinary PR feedback in 5–8 minutes without increased release rework.
If deferred checks repeatedly find regressions in an unclassified area, expand its path
ownership. Do not reduce the mandatory candidate checks to improve this metric.
