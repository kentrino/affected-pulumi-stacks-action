import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";
import { evaluateAffectedStacks, parseWorkflowPath } from "../src/affected.js";
import { resolveDiff } from "../src/diff.js";
import type { PulumiStack } from "../src/types.js";

const tempDirs: string[] = [];
const hooksDir = mkdtempSync(join(tmpdir(), "pulumi-affected-hooks-"));

const appDev: PulumiStack = { project: "app-infra", stack: "dev", dir: "packages/app" };
const appProd: PulumiStack = { project: "app-infra", stack: "prod", dir: "packages/app" };
const app2Dev: PulumiStack = { project: "app-two", stack: "dev", dir: "packages/app-2" };
const app2Prod: PulumiStack = { project: "app-two", stack: "prod", dir: "packages/app-2" };
const baseDev: PulumiStack = { project: "base", stack: "dev", dir: "packages/base" };
const baseProd: PulumiStack = { project: "base", stack: "prod", dir: "packages/base" };
const rootDev: PulumiStack = { project: "root-infra", stack: "dev", dir: "." };
const rootProd: PulumiStack = { project: "root-infra", stack: "prod", dir: "." };
const zeta: PulumiStack = { project: "zeta", stack: "prod", dir: "packages/zeta" };

const candidates: readonly PulumiStack[] = [zeta, appProd, appDev, baseProd, app2Dev];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pulumi-affected-"));
  tempDirs.push(dir);
  return dir;
}

function writeRepoFile(root: string, relativePath: string, content: string): void {
  const absolute = join(root, ...relativePath.split("/"));
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, content);
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "safe.directory=*",
      "-c",
      "user.name=Test User",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      `core.hooksPath=${hooksDir}`,
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test User",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test User",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    },
  );
}

function initRepo(): string {
  const dir = makeTempDir();
  git(dir, ["init", "-b", "main"]);
  return dir;
}

function commitAll(dir: string, message: string): string {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]).trim();
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

afterAll(() => {
  rmSync(hooksDir, { recursive: true, force: true });
});

describe("parseWorkflowPath", () => {
  it("extracts the workflow path after owner and repo", () => {
    expect(parseWorkflowPath("owner/repo/.github/workflows/ci.yml@refs/heads/main")).toBe(
      ".github/workflows/ci.yml",
    );
    expect(
      parseWorkflowPath("  owner/repo/.github/workflows/pulumi-preview.yml@refs/tags/v1  "),
    ).toBe(".github/workflows/pulumi-preview.yml");
    expect(parseWorkflowPath("owner/repo/a/b@refs/heads/feature/name")).toBe("a/b");
  });

  it("strips a leading ./ before and after the owner/repo segments", () => {
    expect(parseWorkflowPath("./owner/repo/.github/workflows/ci.yml@refs/heads/main")).toBe(
      ".github/workflows/ci.yml",
    );
    expect(parseWorkflowPath("owner/repo/./.github/workflows/ci.yml@refs/heads/main")).toBe(
      ".github/workflows/ci.yml",
    );
  });

  it("returns undefined for missing or malformed refs", () => {
    expect(parseWorkflowPath(undefined)).toBeUndefined();
    expect(parseWorkflowPath("")).toBeUndefined();
    expect(parseWorkflowPath("   ")).toBeUndefined();
    expect(parseWorkflowPath("owner/repo/.github/workflows/ci.yml")).toBeUndefined();
    expect(parseWorkflowPath("@refs/heads/main")).toBeUndefined();
    expect(parseWorkflowPath("owner/repo@refs/heads/main")).toBeUndefined();
    expect(parseWorkflowPath("owner/repo/@refs/heads/main")).toBeUndefined();
    expect(parseWorkflowPath("owner/repo/./@refs/heads/main")).toBeUndefined();
  });
});

describe("evaluateAffectedStacks", () => {
  it("returns only the stack named by Pulumi.<stack>.yaml or .yml", () => {
    expect(
      evaluateAffectedStacks({
        stacks: candidates,
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/Pulumi.dev.yaml"],
        },
      }),
    ).toEqual([appDev]);

    expect(
      evaluateAffectedStacks({
        stacks: candidates,
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["./packages/base/Pulumi.prod.yml", "packages\\app-2\\Pulumi.dev.yaml"],
        },
      }),
    ).toEqual([app2Dev, baseProd]);
  });

  it("does not select sibling stacks when the changed stack was filtered out", () => {
    expect(
      evaluateAffectedStacks({
        stacks: [appDev, appProd],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/Pulumi.staging.yaml"],
        },
      }),
    ).toEqual([]);
  });

  it("selects every eligible stack in a project for Pulumi.yaml, Pulumi.yml, and other files", () => {
    expect(
      evaluateAffectedStacks({
        stacks: [appProd, appDev, baseProd],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/Pulumi.yaml"],
        },
      }),
    ).toEqual([appDev, appProd]);

    expect(
      evaluateAffectedStacks({
        stacks: [appProd, appDev],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/Pulumi.yml"],
        },
      }),
    ).toEqual([appDev, appProd]);

    expect(
      evaluateAffectedStacks({
        stacks: [appProd, appDev, zeta],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/src/index.ts", "packages/app/nested/dir/file.ts"],
        },
      }),
    ).toEqual([appDev, appProd]);
  });

  it("treats a nested Pulumi.<stack>.yaml as project-wide for the containing directory", () => {
    expect(
      evaluateAffectedStacks({
        stacks: [appDev, appProd],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/config/Pulumi.dev.yaml"],
        },
      }),
    ).toEqual([appDev, appProd]);
  });

  it("scopes stack config changes to stackConfigDir when configured", () => {
    const customDev: PulumiStack = {
      project: "app-infra",
      stack: "dev",
      dir: "packages/app",
      stackConfigDir: "packages/app/stacks",
    };
    const customProd: PulumiStack = {
      project: "app-infra",
      stack: "prod",
      dir: "packages/app",
      stackConfigDir: "packages/app/stacks",
    };
    const externalDev: PulumiStack = {
      project: "ext-infra",
      stack: "dev",
      dir: "packages/ext",
      stackConfigDir: "configs/ext",
    };
    const externalProd: PulumiStack = {
      project: "ext-infra",
      stack: "prod",
      dir: "packages/ext",
      stackConfigDir: "configs/ext",
    };

    expect(
      evaluateAffectedStacks({
        stacks: [customDev, customProd],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/stacks/Pulumi.dev.yaml"],
        },
      }),
    ).toEqual([customDev]);

    expect(
      evaluateAffectedStacks({
        stacks: [customDev, customProd],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/stacks/Pulumi.staging.yaml"],
        },
      }),
    ).toEqual([]);

    expect(
      evaluateAffectedStacks({
        stacks: [externalDev, externalProd],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["configs/ext/Pulumi.dev.yaml"],
        },
      }),
    ).toEqual([externalDev]);
  });

  it("evaluates the root project and does not confuse packages/app with packages/app-2", () => {
    expect(
      evaluateAffectedStacks({
        stacks: [rootProd, rootDev, appDev, appProd],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["Pulumi.dev.yaml"],
        },
      }),
    ).toEqual([rootDev]);

    expect(
      evaluateAffectedStacks({
        stacks: [rootProd, rootDev],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["Pulumi.yaml", "src/index.ts"],
        },
      }),
    ).toEqual([rootDev, rootProd]);

    expect(
      evaluateAffectedStacks({
        stacks: [rootDev, rootProd, appDev, appProd],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/src/index.ts"],
        },
      }),
    ).toEqual([appDev, appProd, rootDev, rootProd]);

    expect(
      evaluateAffectedStacks({
        stacks: [appDev, appProd, app2Dev, app2Prod],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app-2/src/index.ts"],
        },
      }),
    ).toEqual([app2Dev, app2Prod]);
  });

  it("returns every candidate when a changed file matches global-dependencies", () => {
    const stacks = [zeta, appProd, appDev];

    expect(
      evaluateAffectedStacks({
        stacks,
        diff: { mode: "diff", base: "abc", changedFiles: [".env"] },
        globalDependencies: ".env\nmise.toml\n",
      }),
    ).toEqual([appDev, appProd, zeta]);

    expect(
      evaluateAffectedStacks({
        stacks,
        diff: { mode: "diff", base: "abc", changedFiles: ["src/nested/a.ts"] },
        globalDependencies: "src/**\n",
      }),
    ).toEqual([appDev, appProd, zeta]);

    expect(
      evaluateAffectedStacks({
        stacks,
        diff: { mode: "diff", base: "abc", changedFiles: ["config/app.json"] },
        globalDependencies: "config/\n",
      }),
    ).toEqual([appDev, appProd, zeta]);
  });

  it("honors negation and does not treat an unmatched global pattern as project-wide", () => {
    expect(
      evaluateAffectedStacks({
        stacks: [appDev, appProd, zeta],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["docs/guide.md"],
        },
        globalDependencies: "**\n!docs/**\n",
      }),
    ).toEqual([]);

    expect(
      evaluateAffectedStacks({
        stacks: [appDev, appProd, zeta],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/Pulumi.dev.yaml"],
        },
        globalDependencies: "**\n!packages/**\n",
      }),
    ).toEqual([appDev]);

    expect(
      evaluateAffectedStacks({
        stacks: [appDev, appProd, zeta],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/.env"],
        },
        globalDependencies: ".env\n",
      }),
    ).toEqual([appDev, appProd]);
  });

  it("returns every candidate when the executing workflow file changes", () => {
    const workflowRef = "owner/repo/.github/workflows/ci.yml@refs/heads/main";

    expect(
      evaluateAffectedStacks({
        stacks: [zeta, appDev, appProd],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: [".github/workflows/ci.yml"],
        },
        workflowRef,
      }),
    ).toEqual([appDev, appProd, zeta]);

    expect(
      evaluateAffectedStacks({
        stacks: [appDev, appProd],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: [".github/workflows/other.yml"],
        },
        workflowRef,
      }),
    ).toEqual([]);

    expect(
      evaluateAffectedStacks({
        stacks: [appDev, appProd, zeta],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: ["packages/app/Pulumi.prod.yaml"],
        },
        workflowRef: "not a workflow ref",
      }),
    ).toEqual([appProd]);

    expect(
      evaluateAffectedStacks({
        stacks: [appDev],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: [".github/workflows/ci.yml"],
        },
      }),
    ).toEqual([]);
  });

  it("returns every eligible candidate in fallback mode", () => {
    expect(
      evaluateAffectedStacks({
        stacks: [zeta, appProd, appDev, appDev],
        diff: {
          mode: "fallback",
          reason: 'event "workflow_dispatch" does not provide a diff base',
        },
      }),
    ).toEqual([appDev, appProd, zeta]);
  });

  it("returns an empty list when nothing changed or no eligible stack is affected", () => {
    expect(
      evaluateAffectedStacks({
        stacks: [appDev, appProd],
        diff: { mode: "diff", base: "abc", changedFiles: [] },
      }),
    ).toEqual([]);

    expect(
      evaluateAffectedStacks({
        stacks: [appDev, appProd],
        diff: { mode: "diff", base: "abc", changedFiles: ["README.md", "docs/guide.md"] },
        globalDependencies: "",
      }),
    ).toEqual([]);
  });

  it("deduplicates and sorts mixed project and stack changes", () => {
    expect(
      evaluateAffectedStacks({
        stacks: [zeta, baseProd, appProd, baseDev, appDev, appDev],
        diff: {
          mode: "diff",
          base: "abc",
          changedFiles: [
            "packages/app/Pulumi.dev.yaml",
            "packages/app/src/index.ts",
            "packages/base/Pulumi.prod.yaml",
            "packages/zeta/README.md",
          ],
        },
      }),
    ).toEqual([appDev, appProd, baseProd, zeta]);
  });
});

describe("resolveDiff and evaluateAffectedStacks", () => {
  const stacks: readonly PulumiStack[] = [appProd, appDev, baseDev, baseProd, zeta];

  it("limits a real diff to the stack whose config changed", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    const base = commitAll(repo, "initial");
    writeRepoFile(repo, "packages/app/Pulumi.dev.yaml", "config: {}\n");
    commitAll(repo, "dev config");

    const diff = resolveDiff({ cwd: repo, base });
    expect(evaluateAffectedStacks({ stacks, diff })).toEqual([appDev]);
  });

  it("marks both source and destination projects as affected when a file is moved between projects", () => {
    const repo = initRepo();
    writeRepoFile(
      repo,
      "packages/app/src/shared.ts",
      "export const sharedValue = 'keep-identical-for-rename-detection';\n",
    );
    const base = commitAll(repo, "initial");

    mkdirSync(join(repo, "packages/base/src"), { recursive: true });
    git(repo, ["mv", "packages/app/src/shared.ts", "packages/base/src/shared.ts"]);
    commitAll(repo, "move shared file");

    const diff = resolveDiff({ cwd: repo, base });
    expect(evaluateAffectedStacks({ stacks, diff })).toEqual([appDev, appProd, baseDev, baseProd]);
  });

  it("uses the explicit base to choose which commits are compared", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    const first = commitAll(repo, "initial");
    writeRepoFile(repo, "packages/app/Pulumi.prod.yaml", "config: {}\n");
    const second = commitAll(repo, "app prod");
    writeRepoFile(repo, "packages/base/Pulumi.dev.yaml", "config: {}\n");
    commitAll(repo, "base dev");

    const fromFirst = resolveDiff({
      cwd: repo,
      base: first,
      eventName: "workflow_dispatch",
    });
    expect(evaluateAffectedStacks({ stacks, diff: fromFirst })).toEqual([appProd, baseDev]);

    const fromSecond = resolveDiff({ cwd: repo, base: second });
    expect(evaluateAffectedStacks({ stacks, diff: fromSecond })).toEqual([baseDev]);
  });

  it("returns every candidate for workflow_dispatch, an all-zero before SHA, and a shallow clone", () => {
    const origin = initRepo();
    writeRepoFile(origin, "README.md", "initial\n");
    const first = commitAll(origin, "initial");
    writeRepoFile(origin, "packages/app/Pulumi.dev.yaml", "config: {}\n");
    commitAll(origin, "dev config");

    const workflowDispatch = resolveDiff({ cwd: origin, eventName: "workflow_dispatch" });
    expect(workflowDispatch.mode).toBe("fallback");
    expect(evaluateAffectedStacks({ stacks, diff: workflowDispatch })).toEqual([
      appDev,
      appProd,
      baseDev,
      baseProd,
      zeta,
    ]);

    const eventPath = join(makeTempDir(), "event.json");
    writeFileSync(
      eventPath,
      JSON.stringify({ before: "0000000000000000000000000000000000000000" }),
    );
    const allZero = resolveDiff({ cwd: origin, eventName: "push", eventPath });
    expect(allZero).toEqual({ mode: "fallback", reason: "push before SHA is an all-zero SHA" });
    expect(evaluateAffectedStacks({ stacks, diff: allZero })).toEqual([
      appDev,
      appProd,
      baseDev,
      baseProd,
      zeta,
    ]);

    const clone = makeTempDir();
    git(origin, ["clone", "--depth", "1", "--no-local", `file://${origin}`, clone]);
    const unreachable = resolveDiff({ cwd: clone, base: first });
    expect(unreachable.mode).toBe("fallback");
    expect(evaluateAffectedStacks({ stacks, diff: unreachable })).toEqual([
      appDev,
      appProd,
      baseDev,
      baseProd,
      zeta,
    ]);
  });

  it("returns an empty list when the real diff misses every eligible stack", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    const base = commitAll(repo, "initial");
    writeRepoFile(repo, "docs/guide.md", "docs\n");
    commitAll(repo, "docs");

    const diff = resolveDiff({ cwd: repo, base });
    expect(
      evaluateAffectedStacks({
        stacks,
        diff,
        globalDependencies: ".env\nsrc/**\n",
        workflowRef: "owner/repo/.github/workflows/ci.yml@refs/heads/main",
      }),
    ).toEqual([]);
  });

  it("returns every candidate when the diff touches a global dependency or the workflow", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    const base = commitAll(repo, "initial");
    writeRepoFile(repo, ".github/workflows/ci.yml", "name: ci\n");
    writeRepoFile(repo, "src/shared.ts", "export const shared = true;\n");
    commitAll(repo, "shared");

    const diff = resolveDiff({ cwd: repo, eventName: "push", eventPath: writeEvent(base) });
    expect(
      evaluateAffectedStacks({
        stacks,
        diff,
        globalDependencies: "src/**\n",
        workflowRef: "owner/repo/.github/workflows/ci.yml@refs/heads/main",
      }),
    ).toEqual([appDev, appProd, baseDev, baseProd, zeta]);
  });
});

function writeEvent(before: string): string {
  const dir = makeTempDir();
  const file = join(dir, "event.json");
  writeFileSync(file, JSON.stringify({ before }));
  return file;
}
