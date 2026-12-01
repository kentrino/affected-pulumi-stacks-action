---
title: Set up TypeScript project tooling, bundler, and CI workflow
labels:
  - setup
  - ci
---

# Problem

The repository currently contains only `README.md` and `docs/goal.md`. Before implementing the GitHub Action logic, we need a lightweight TypeScript project scaffold with lint, typecheck, test, and tree-shaken/minified build scripts, plus a CI workflow that enforces them on every push and pull request.

# Requirements

- Initialize the Node.js / TypeScript project (`package.json`, `tsconfig.json`, `.gitignore`) targeting the current Node.js runtime supported by GitHub Actions (`node20` or `node24` — pick one consistently and document it).
- Configure tooling for:
  - Lint and formatting checks
  - TypeScript typechecking (`tsc --noEmit`)
  - Automated unit/integration testing
  - Bundling `src/index.ts` into a single, self-contained distribution file (e.g., `dist/index.js`) with tree-shaking and minification enabled.
- Keep runtime dependencies minimal (prefer Node.js built-ins such as `node:fs`, `node:path`, `node:child_process`, and `process.env`; avoid heavy packages like `@actions/github`).
- Add a minimal placeholder entrypoint in `src/` and a passing smoke test so every check command exercises real source and test files.
- Add `.github/workflows/ci.yml` running lint, typecheck, test, and build checks.

# Acceptance Criteria

- Local commands for lint, typecheck, test, and build all succeed from a clean install.
- The build produces a minified, tree-shaken bundle in `dist/`.
- `.github/workflows/ci.yml` runs lint, typecheck, test, and build checks.
- No unnecessary runtime dependencies are added to `package.json`.

# Related Files

- `docs/goal.md`
- `README.md`
