---
title: Wire up GitHub Action entrypoint, action.yml, and distribution bundle
depends_on:
  - 0003-diff-resolution-and-affected-evaluation
labels:
  - action
  - packaging
---

# Problem

With stack discovery, filtering, diff resolution, and affected evaluation implemented, we need the runnable GitHub Action entrypoint, `action.yml` metadata, and verified distribution bundle so repositories can consume `kentrino/affected-pulumi-stacks-action` directly.

# Requirements

- **Action Metadata (`action.yml`)**:
  - Define inputs matching `docs/goal.md` and `README.md`:
    - `stacks` (default: `**`)
    - `global-dependencies` (default: `""`)
    - `base` (optional, default: `""`)
  - Define outputs:
    - `stacks`: compact JSON array of `{"project": string, "stack": string, "dir": string}`
    - `count`: stringified length (`"0"` with `"[]"` when none are affected)
  - Point `runs.using` at the target Node.js runtime and `runs.main` at the built bundle (`dist/index.js`).
- **Action Entrypoint (`src/index.ts`)**:
  - Read inputs directly from `INPUT_*` environment variables (no `@actions/core` / `@actions/github` required unless strictly justified).
  - Run discovery -> filtering -> diff resolution -> affected evaluation.
  - Write `stacks` and `count` outputs to the file specified by `GITHUB_OUTPUT` using standard GitHub Actions output syntax.
  - Report clear, actionable errors to stderr and exit non-zero on unexpected failures.
- **Bundle & Verification**:
  - Build and commit (or verify CI build freshness for) the minified, tree-shaken `dist/index.js` bundle, confirming it stays small and self-contained.
  - Add integration tests that execute the built `dist/index.js` against temporary Git repositories with simulated `INPUT_*`, `GITHUB_EVENT_PATH`, `GITHUB_WORKFLOW_REF`, and `GITHUB_OUTPUT` environment variables.
  - Verify `README.md` and `action.yml` match `docs/goal.md` (inputs, defaults, outputs, and usage examples).

# Acceptance Criteria

- Executing `node dist/index.js` in a temporary Git repo writes the expected `stacks` JSON and `count` to `GITHUB_OUTPUT` for affected, empty (`[]` / `"0"`), and fallback scenarios.
- `action.yml` matches all inputs, defaults, and outputs specified in `docs/goal.md`.
- CI checks (lint, typecheck, test, build, and bundle freshness check if `dist/index.js` is tracked) all pass.

# Related Files

- `docs/goal.md`
- `README.md`
