# affected-pulumi-stacks-action

A repository-agnostic GitHub Action that discovers Pulumi projects and stacks from `Pulumi.yaml` / `Pulumi.<stack>.yaml` and outputs a matrix of stacks affected by the current Git diff.

## Features

- **Zero-config stack discovery** — Automatically scans `Pulumi.yaml` (`name` -> `project`, directory -> `dir`) and sibling `Pulumi.<stack>.yaml` files. When `Pulumi.yaml` sets `stackConfigDir`, stack files are read from that directory instead.
- **Unified glob filtering** — Include or exclude stacks per workflow using `<project>/<stack>` patterns with `!` negation (see [Pattern syntax](#pattern-syntax)).
- **Stack-scoped config detection** — Changing `Pulumi.dev.yaml` (in the project directory, or in `stackConfigDir` when configured) only triggers the `dev` stack, while changing project source files or `Pulumi.yaml` triggers all stacks in that project.
- **Global dependencies** — Define shared files or directories (like `pnpm-lock.yaml`, `mise.toml`, or `src/**`) that affect all stacks when changed.
- **Implicit workflow tracking** — Automatically treats the currently running workflow file (via `GITHUB_WORKFLOW_REF`) as a global dependency.
- **Fail-safe fallback** — Falls back to all matching stacks when a diff cannot be computed (e.g., `workflow_dispatch` or the initial push of a new branch).

## Usage

### Preview Workflow

```yaml
name: Pulumi Preview

on:
  pull_request:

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
      fail-fast: false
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

### Deploy Workflow

Because the action is intentionally unaware of `preview` vs `deploy` modes, workflow-specific exclusions are expressed directly in `stacks`:

```yaml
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

> **Note:** Make sure `actions/checkout` runs with `fetch-depth: 0` (or sufficient history) so Git can compute the diff against the base commit.

## Inputs

| Input                 | Default       | Description                                                                                                                                                                                                                                |
| --------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `stacks`              | `**`          | Newline-separated glob patterns matching `<project>/<stack>`. Prefix a pattern with `!` to exclude (e.g., `!bootstrap/*`, `!app-infra/dev`).                                                                                               |
| `global-dependencies` | `""`          | Newline-separated file/directory glob patterns. If any changed file matches, all filtered stacks are marked as affected.                                                                                                                   |
| `ignore`              | `""`          | Newline-separated glob patterns for repo-relative directories to skip during discovery (e.g., `**/fixtures/`), on top of `.git` and `node_modules`.                                                                                        |
| `working-directory`   | `""`          | Repository root to scan, relative to `GITHUB_WORKSPACE`. Set it when `actions/checkout` uses `path:`. It must be the root of the Git repository; a subdirectory falls back to all filtered stacks. Output `dir` values are relative to it. |
| `base`                | Auto-detected | Optional Git ref or SHA to override the diff base determined from the GitHub Actions event context. Compared with `HEAD` from their merge base.                                                                                            |

### Pattern syntax

`stacks`, `global-dependencies`, and `ignore` take one pattern per line. Blank lines are skipped and a leading `./` is ignored.

| Pattern  | Matches                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------ |
| `*`      | Any characters except `/`, including a leading dot (`*.yaml`, `.env*`).                          |
| `**`     | Any characters including `/`. `**/` matches zero or more directories (`**/a.ts` matches `a.ts`). |
| `?`      | One character except `/`.                                                                        |
| `dir/`   | Everything under `dir` (same as `dir/**`).                                                       |
| `!<pat>` | Excludes what `<pat>` matches.                                                                   |

- Every other character is literal. Character classes (`[abc]`), braces (`{a,b}`), and `#` comments are not supported.
- A pattern must match the whole value: `src` matches only a file named `src`, so write `src/` or `src/**` for a directory, and `**/.env` to match `.env` at any depth.
- Rules apply in order and the last match wins, so `**`, `!bootstrap/*`, `bootstrap/dev` re-includes `bootstrap/dev`.
- A list with only `!` patterns starts from "everything". That is convenient for `stacks` (`!bootstrap/*` means all stacks but those), but in `global-dependencies` a lone `!docs/**` makes every file outside `docs/` a global dependency. Add positive patterns first if that is not what you want.
- `ignore` patterns are matched against directory paths (`packages/app`), with or without a trailing `/`. Skipping a directory skips everything below it, so a `!` rule cannot re-include a child of an ignored directory.

## Outputs

| Output   | Description                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------- |
| `stacks` | JSON array of affected stacks: `[{"project": "<name>", "stack": "<stack>", "dir": "<path>"}]`.                |
| `count`  | Number of affected stacks (useful for skipping downstream jobs with `if: needs.detect.outputs.count != '0'`). |

### Example Output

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

## How It Works

1. **Discover stacks**: Scans the repository for `Pulumi.yaml` files, reads each project's `name`, and pairs it with every sibling `Pulumi.<stack>.yaml` file. If the project configures `stackConfigDir`, those stack files are read from that directory instead.
2. **Filter stacks**: Applies the `stacks` glob patterns (including `!` exclusions) against `<project>/<stack>`.
3. **Resolve diff**: Picks a base commit and lists the files changed up to `HEAD` (renames count as a deletion plus an addition, so both sides are reported).
   - `pull_request`: merge-base diff (`<base.sha>...HEAD`), so commits that landed only on the base branch are not reported.
   - `merge_group` (merge queue): merge-base diff from the group's `base_sha`.
   - `push`: direct diff (`<before>..HEAD`), so commits dropped by a force-push are still reported.
   - Explicit `base`: always a merge-base diff (`<base>...HEAD`), on every event including `push`.
   - Anything else falls back to all filtered stacks: `workflow_dispatch`, `schedule`, an initial branch push, a base commit missing from a shallow clone, and `pull_request_target` (its default checkout is the base branch, so there is nothing to compare; pass `base` after checking out the pull request head if you need a diff there).
   - The step log shows which mode was used and, for a fallback, the reason.
4. **Match affected stacks**:
   - If any changed file matches `global-dependencies` or the currently executing workflow file (`GITHUB_WORKFLOW_REF`), all filtered stacks are returned.
   - If a changed file is `Pulumi.<stack>.yaml` in the project directory (or in `stackConfigDir` when configured), only that specific `<stack>` is included.
   - If any other file under `<dir>/` changed (including `Pulumi.yaml` or source code), all filtered stacks in that project are included.

Discovery fails the step when a `Pulumi.yaml` has no top-level `name`. If such a file is a test fixture or template rather than a real project, exclude its directory with `ignore`.

## Limitations

1. **Stacks without config files**: Stacks that do not have a `Pulumi.<stack>.yaml` (or `.yml`) file in the project directory (or its `stackConfigDir`) are not discovered.
2. **Out-of-directory source references**: Projects referencing code outside their directory (for example via `main: ../src` or shared workspace packages) must list those paths in `global-dependencies`.
3. **Reusable workflows (`workflow_call`)**: Inside a reusable workflow, `GITHUB_WORKFLOW_REF` points to the caller workflow, so changes to the called reusable workflow file itself are not automatically tracked (add it to `global-dependencies` if needed).

## Development

The action targets **Node.js 24** (`node24` on GitHub Actions) and uses [Vite+](https://viteplus.dev/) (`vp`).

```bash
vp install
vp run ready
```

`vp pack` (`vp run build`) bundles `src/index.ts` into a tree-shaken, unminified `dist/index.js` with no runtime dependencies.

## License

MIT
