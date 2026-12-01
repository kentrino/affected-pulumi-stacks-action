# Goal: `kentrino/affected-pulumi-stacks-action`

## Overview

Build a repository-agnostic GitHub Action that automatically discovers Pulumi projects and stacks from `Pulumi.yaml` and `Pulumi.<stack>.yaml`, determines which stacks are affected by the current Git diff, and outputs them as a JSON matrix for downstream GitHub Actions jobs.

## Background

In Pulumi monorepos, teams often maintain custom scripts to determine which stacks need `pulumi preview` or `pulumi up` on a given change. Those scripts tend to hardcode repository-specific details that make reuse across repositories difficult:

1. Manual enumerations of projects, stacks, working directories, and deployment flags (e.g., `deploy: false`).
2. Hardcoded shared files and directories (e.g., `.env`, `mise.toml`, `pnpm-lock.yaml`, `src/`).
3. Hardcoded workflow file paths (e.g., `.github/workflows/pulumi-${mode}.yml`).

`affected-pulumi-stacks-action` generalizes this logic so any Pulumi repository can adopt it with minimal `with:` configuration.

## Design Principles

- **Auto-discovery first**
  - Scan the repository for `Pulumi.yaml` files, using `name` as `project` and the parent directory as `dir`, paired with sibling `Pulumi.<stack>.yaml` files as `stack`.
  - Use `Pulumi.yaml`'s `name` rather than the directory name so `project` matches Pulumi's own identifier; expose the directory separately as `dir`.
- **No `mode` or `deploy: false` concept**
  - Rules like "`dev` runs on preview only, not deploy" are workflow/repository concerns.
  - The Action has no notion of preview vs. deploy; each workflow expresses its own scope via the `stacks` filter.
- **Single unified `stacks` filter**
  - Instead of splitting into `exclude-projects` and `exclude-stacks`, use newline-separated glob patterns matching `<project>/<stack>` with `!` negation (ordered, last match wins, like GitHub Actions `on.push.paths`; only `*`, `**`, `?`, and a trailing `/` are special).
  - Both project-level (`!project/*`) and stack-level (`!project/stack`) exclusions are expressed uniformly.
- **`global-dependencies` naming**
  - Mirrors Turborepo's `globalDependencies` so the semantics ("if any of these change, all stacks are affected") are immediately clear from the name.
- **Implicit global dependency on the executing workflow**
  - Extract the current workflow path from `GITHUB_WORKFLOW_REF` automatically so workflow edits trigger all stacks without requiring users to list the workflow file manually.
- **Stack-scoped `Pulumi.<stack>.yaml` detection**
  - Editing `Pulumi.dev.yaml` only marks `dev` as affected, not `prod`.
  - Editing any other file in the project directory (including `Pulumi.yaml` or source code) marks all filtered stacks in that project as affected.
- **Fail-safe fallback to all stacks**
  - When a diff cannot be computed (e.g., `workflow_dispatch`, initial push of a new branch, unreachable base commit), return all filtered stacks rather than risking silently skipping changes.
- **Keep the bundle small**
  - Prefer Node.js built-in modules (`node:fs`, `node:path`, `node:child_process`, `process.env`) and tiny, tree-shakeable dependencies (or zero runtime dependencies where practical).
  - Avoid pulling in heavy packages (such as `@actions/github` or large YAML/CLI frameworks) when reading `GITHUB_EVENT_PATH`, parsing `name:` from `Pulumi.yaml`, or writing to `GITHUB_OUTPUT` can be done directly with minimal code.
  - Bundle with tree-shaking (without minification so committed `dist/` diffs stay readable) so the distributed artifact stays lightweight and fast to start.

### Non-Goals

- Running `pulumi preview` or `pulumi up` itself.
- Parsing Pulumi `StackReference` declarations to build cross-project dependency graphs.
- Detecting remote/external changes outside the Git repository.

## Interface Specification

### Inputs

| Input | Default | Description |
| --- | --- | --- |
| `stacks` | `**` | Newline-separated glob patterns for `<project>/<stack>`. Prefix with `!` to exclude. |
| `global-dependencies` | `""` | Newline-separated file/directory glob patterns that mark all filtered stacks as affected when changed. |
| `ignore` | `""` | Newline-separated glob patterns for repo-relative directories to skip during discovery, on top of `.git` and `node_modules`. |
| `working-directory` | `""` | Repository root to scan, relative to `GITHUB_WORKSPACE` (for `actions/checkout` with `path:`). |
| `base` | Auto-detected from event | Optional Git ref or SHA to override the diff base. |

### Outputs

| Output | Format | Description |
| --- | --- | --- |
| `stacks` | JSON array string | Affected stacks, each shaped as `{"project": string, "stack": string, "dir": string}`. |
| `count` | Numeric string | Number of affected stacks (for downstream job `if:` guards). |

#### Example `stacks` Output

```json
[
  {
    "project": "app-infra",
    "stack": "dev",
    "dir": "packages/app"
  },
  {
    "project": "app-infra",
    "stack": "prod",
    "dir": "packages/app"
  }
]
```

## Detection Logic Requirements

1. **Stack Discovery**
   - Recursively locate `Pulumi.yaml` (and `Pulumi.yml` if present), ignoring non-project directories such as `.git` and `node_modules`.
   - Parse `name` from `Pulumi.yaml` and discover all sibling `Pulumi.<stack>.yaml` files to construct `(project, stack, dir)` candidates.
2. **Stack Filtering**
   - Evaluate `stacks` glob patterns in order against `<project>/<stack>` to determine the eligible candidate stacks.
3. **Diff Resolution**
   - Use `base` if provided, compared from its merge base with `HEAD` (`<base>...HEAD`) on every event.
   - Otherwise resolve the comparison base from the GitHub Actions event context: PR base SHA for `pull_request` and `base_sha` for `merge_group` (merge-base diff), `before` SHA for `push` (direct diff, so commits dropped by a force-push still count).
   - Disable rename detection so a moved file reports both its old and new path.
   - If the diff cannot be computed (`workflow_dispatch`, all-zero `before` SHA on initial branch push, missing commit in shallow clone, etc.), enter full-fallback mode. `pull_request_target` also falls back, because its default checkout is the base branch.
   - Log the mode, and the reason for any fallback.
4. **Affected Evaluation**
   - Full-fallback mode: return all eligible candidate stacks.
   - If any changed file matches `global-dependencies` or the current workflow path parsed from `GITHUB_WORKFLOW_REF`: return all eligible candidate stacks.
   - Otherwise, for each changed file:
     - Matches `<dir>/Pulumi.<stack>.yaml` -> include only that `<stack>` for `<project>` (if eligible).
     - Matches any other file under `<dir>/` (including `Pulumi.yaml` and source files) -> include all eligible stacks for `<project>`.
5. **Output Normalization**
   - Deduplicate results and sort deterministically by `project`, then `stack`.
   - Emit `stacks` as compact JSON and `count` as the stringified length (`"0"` with `"[]"` when none are affected).

## Usage Example

```yaml
# .github/workflows/pulumi-preview.yml
jobs:
  detect:
    runs-on: ubuntu-latest
    outputs:
      stacks: ${{ steps.affected.outputs.stacks }}
      count: ${{ steps.affected.outputs.count }}
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: kentrino/affected-pulumi-stacks-action@v1
        id: affected
        with:
          stacks: |
            **
            !bootstrap/*
          global-dependencies: |
            .env
            mise.toml
            pnpm-lock.yaml
            src/**

  preview:
    needs: detect
    if: needs.detect.outputs.count != '0'
    runs-on: ubuntu-latest
    strategy:
      matrix:
        include: ${{ fromJSON(needs.detect.outputs.stacks) }}
    steps:
      - uses: actions/checkout@v4
      - name: Pulumi preview
        uses: pulumi/actions@v6
        with:
          command: preview
          stack-name: ${{ matrix.stack }}
          work-dir: ${{ matrix.dir }}
          comment-on-pr: true
```

In the deploy workflow, excluding `dev` is a single additional line in `stacks`:

```yaml
# .github/workflows/pulumi-deploy.yml
- uses: kentrino/affected-pulumi-stacks-action@v1
  id: affected
  with:
    stacks: |
      **
      !bootstrap/*
      !app-infra/dev
    global-dependencies: |
      .env
      mise.toml
      pnpm-lock.yaml
      src/**
```

## Definition of Done

- `action.yml` and the Node.js Action implementation are complete and runnable.
- The built bundle is kept small by minimizing runtime dependencies and enabling tree-shaking (without minification, keeping committed diffs readable).
- Automated tests cover:
  - Auto-discovery of `Pulumi.yaml` + `Pulumi.<stack>.yaml` (single-project and monorepo layouts).
  - `stacks` glob inclusion and `!` exclusion (project-level and stack-level).
  - Stack-scoped `Pulumi.<stack>.yaml` changes vs. project-wide file changes.
  - `global-dependencies` and implicit `GITHUB_WORKFLOW_REF` matching.
  - Fallback to all eligible stacks when diff cannot be computed (`workflow_dispatch`, initial branch push, etc.).
  - Explicit `base` input override.
  - Empty match output (`stacks: "[]"`, `count: "0"`).
- CI passes lint, typecheck, test, and build checks.
