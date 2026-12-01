---
title: Implement Pulumi stack discovery and glob-based stack filtering
depends_on:
  - 0001-project-setup-and-ci
labels:
  - feature
  - core
---

# Problem

To determine which Pulumi stacks are affected by a Git diff, the Action must first auto-discover all Pulumi projects and stacks in the repository without manual enumerations, and filter them according to the workflow's `stacks` glob input.

# Requirements

- **Stack Discovery**:
  - Recursively scan the repository root for `Pulumi.yaml` (and `Pulumi.yml` if present), skipping non-project directories such as `.git` and `node_modules`.
  - Parse the `name` field from `Pulumi.yaml` / `Pulumi.yml` without pulling in a heavy YAML framework (handle common YAML string forms such as unquoted, single-quoted, double-quoted, and trailing comments).
  - Discover all sibling `Pulumi.<stack>.yaml` (and `Pulumi.<stack>.yml` if present) files in each project directory to construct `{ project, stack, dir }` candidates, where `project` is `Pulumi.yaml`'s `name` and `dir` is the repo-relative POSIX path to the project directory (e.g., `"."` for root or `"packages/app"`).
- **Stack Filtering**:
  - Parse newline-separated glob patterns from the `stacks` input (default `**`), ignoring blank lines and trimming whitespace.
  - Evaluate patterns in order against `<project>/<stack>`, supporting `!` negation for both project-level (`!bootstrap/*`) and stack-level (`!app-infra/dev`) exclusions (matching GitHub Actions `on.push.paths` semantics).
  - Deduplicate results and sort deterministically by `project`, then `stack`.
- **Bundle Footprint**:
  - Prefer Node.js built-ins or a tiny, tree-shakeable glob helper to keep the final bundle small.

# Acceptance Criteria

- Automated tests cover:
  - Single-project (root `Pulumi.yaml`) and monorepo (nested `Pulumi.yaml`) discovery.
  - `Pulumi.yaml` vs `Pulumi.yml` handling and skipping `.git` / `node_modules`.
  - `stacks` inclusion globs, project-level `!project/*` exclusions, stack-level `!project/stack` exclusions, and ordered re-inclusion/exclusion rules.
  - Deterministic sorting by `project`, then `stack`.
- Lint, typecheck, test, and build checks pass.

# Related Files

- `docs/goal.md`
- `README.md`
