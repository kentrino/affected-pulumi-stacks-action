---
title: Implement Git diff resolution and affected stack evaluation
depends_on:
  - 0002-stack-discovery-and-filtering
labels:
  - feature
  - core
---

# Problem

Given the filtered candidate stacks, the Action needs to resolve the Git diff base from either an explicit input or the GitHub Actions event context, fall back safely when a diff cannot be computed, and determine which candidate stacks are affected by the changed files.

# Requirements

- **Diff Base Resolution**:
  - Use the explicit `base` input if provided.
  - Otherwise read the GitHub Actions event payload from `GITHUB_EVENT_PATH` (with `GITHUB_EVENT_NAME`) using `node:fs` directly:
    - `pull_request` (and `pull_request_target`): use `pull_request.base.sha`.
    - `push`: use `before` SHA.
  - Compute changed file paths against `HEAD` using `git diff` via `node:child_process`.
  - Enter **full-fallback mode** whenever a diff cannot be computed reliably: e.g., `workflow_dispatch` or other non-diff events, all-zero `before` SHA on initial branch push, missing `GITHUB_EVENT_PATH`, or unreachable/missing base commit (such as a shallow clone).
- **Affected Stack Evaluation**:
  - In full-fallback mode, return all eligible candidate stacks.
  - Extract the currently executing workflow file path from `GITHUB_WORKFLOW_REF` (e.g., `owner/repo/.github/workflows/ci.yml@refs/heads/main` -> `.github/workflows/ci.yml`) and treat it as an implicit global dependency.
  - Parse newline-separated `global-dependencies` glob patterns. If any changed file matches a `global-dependencies` pattern or the executing workflow path, return all eligible candidate stacks.
  - Otherwise, for each changed file:
    - If it matches `<dir>/Pulumi.<stack>.yaml` (or `.yml`), include only that `<stack>` for `<project>` (if eligible).
    - If it matches any other file under `<dir>/` (including `Pulumi.yaml` and source files), include all eligible stacks for `<project>`.
  - Deduplicate and sort the final list deterministically by `project`, then `stack`.

# Acceptance Criteria

- Automated tests cover:
  - Stack-scoped `Pulumi.<stack>.yaml` changes (only the matching stack is returned).
  - Project-wide changes (`Pulumi.yaml` or source files under `<dir>/` trigger all eligible stacks in that project).
  - `global-dependencies` matching (file and directory globs trigger all eligible stacks).
  - Implicit `GITHUB_WORKFLOW_REF` matching (editing the executing workflow triggers all eligible stacks).
  - Fallback to all eligible stacks on `workflow_dispatch`, all-zero `before` SHA, and unreachable base commit.
  - Explicit `base` input override.
  - Empty match result when changes do not affect any eligible stack.
- Lint, typecheck, test, and build checks pass.

# Related Files

- `docs/goal.md`
- `README.md`
