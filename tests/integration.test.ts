import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";
import type { PulumiStack } from "../src/types.js";

const distPath = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const tempDirs: string[] = [];
const hooksDir = mkdtempSync(join(tmpdir(), "pulumi-action-hooks-"));

const appDev: PulumiStack = { project: "app-infra", stack: "dev", dir: "packages/app" };
const appProd: PulumiStack = { project: "app-infra", stack: "prod", dir: "packages/app" };
const baseDev: PulumiStack = { project: "base", stack: "dev", dir: "packages/base" };
const baseProd: PulumiStack = { project: "base", stack: "prod", dir: "packages/base" };
const otherDev: PulumiStack = { project: "other", stack: "dev", dir: "packages/other" };
const allStacks: readonly PulumiStack[] = [appDev, appProd, baseDev, baseProd, otherDev];

interface RunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly output: string;
}

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pulumi-action-"));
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

function writeProject(root: string, dir: string, project: string, stacks: readonly string[]): void {
  writeRepoFile(root, `${dir}/Pulumi.yaml`, `name: ${project}\nruntime: nodejs\n`);
  for (const stack of stacks) {
    writeRepoFile(root, `${dir}/Pulumi.${stack}.yaml`, "config: {}\n");
  }
}

function seedRepo(): { readonly dir: string; readonly base: string } {
  const dir = initRepo();
  writeProject(dir, "packages/app", "app-infra", ["dev", "prod"]);
  writeProject(dir, "packages/base", "base", ["dev", "prod"]);
  writeProject(dir, "packages/other", "other", ["dev"]);
  writeRepoFile(dir, "README.md", "initial\n");
  const base = commitAll(dir, "initial");
  return { dir, base };
}

function writeEvent(payload: unknown): string {
  const dir = makeTempDir();
  const file = join(dir, "event.json");
  writeFileSync(file, JSON.stringify(payload));
  return file;
}

function actionEnv(
  overrides: Readonly<Record<string, string | undefined>>,
  outputPath: string | undefined,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    LANG: process.env.LANG,
    INPUT_STACKS: "**",
    "INPUT_GLOBAL-DEPENDENCIES": "",
    INPUT_BASE: "",
  };

  if (outputPath !== undefined) {
    env.GITHUB_OUTPUT = outputPath;
  }

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  return env;
}

function runBundle(
  overrides: Readonly<Record<string, string | undefined>>,
  options?: { readonly cwd?: string; readonly captureOutput?: boolean },
): RunResult {
  const captureOutput = options?.captureOutput ?? true;
  const outputPath = captureOutput ? join(makeTempDir(), "github_output.txt") : undefined;
  if (outputPath !== undefined) {
    writeFileSync(outputPath, "");
  }

  const result = spawnSync(process.execPath, [distPath], {
    cwd: options?.cwd ?? tmpdir(),
    encoding: "utf8",
    env: actionEnv(overrides, outputPath),
  });

  if (result.error !== undefined) {
    throw result.error;
  }

  return {
    status: result.status ?? -1,
    stdout: result.stdout,
    stderr: result.stderr,
    output: outputPath === undefined ? "" : readFileSync(outputPath, "utf8"),
  };
}

function parseGitHubOutput(content: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  const lines = content.split("\n");
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    index += 1;
    if (line.length === 0) {
      continue;
    }

    const heredoc = /^([A-Za-z0-9_-]+)<<(.+)$/.exec(line);
    if (heredoc !== null) {
      const name = heredoc[1] ?? "";
      const delimiter = heredoc[2] ?? "";
      const valueLines: string[] = [];
      while (index < lines.length && lines[index] !== delimiter) {
        valueLines.push(lines[index] ?? "");
        index += 1;
      }
      if (lines[index] !== delimiter) {
        throw new Error(`missing output delimiter for ${name}`);
      }
      index += 1;
      parsed[name] = valueLines.join("\n");
      continue;
    }

    const separator = line.indexOf("=");
    if (separator === -1) {
      throw new Error(`unrecognized output line: ${line}`);
    }
    parsed[line.slice(0, separator)] = line.slice(separator + 1);
  }

  return parsed;
}

function expectOutputs(result: RunResult, stacks: readonly PulumiStack[]): void {
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");

  const parsed = parseGitHubOutput(result.output);
  expect(parsed.stacks).toBe(JSON.stringify(stacks));
  expect(parsed.count).toBe(String(stacks.length));
  expect(JSON.stringify(JSON.parse(parsed.stacks ?? "null"))).toBe(parsed.stacks);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

afterAll(() => {
  rmSync(hooksDir, { recursive: true, force: true });
});

describe("dist/index.js", () => {
  it("is built before the integration suite runs", () => {
    expect(existsSync(distPath)).toBe(true);
  });

  it("builds dist before running tests in package.json ready script", () => {
    const pkgPath = fileURLToPath(new URL("../package.json", import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    const steps = (pkg.scripts?.ready ?? "").split("&&").map((step) => step.trim());
    const buildIndex = steps.findIndex((step) => step === "vp run build");
    const testIndex = steps.findIndex((step) => step === "vp test");

    expect(buildIndex).toBeGreaterThanOrEqual(0);
    expect(testIndex).toBeGreaterThanOrEqual(0);
    expect(buildIndex).toBeLessThan(testIndex);
  });

  it("checks dist in CI with git status --porcelain so untracked files are detected", () => {
    const ciPath = fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url));
    const ciWorkflow = readFileSync(ciPath, "utf8");

    expect(ciWorkflow).toContain("git status --porcelain");
    expect(ciWorkflow).not.toContain("git diff --exit-code -- dist");
  });

  it("returns stack-scoped and project-wide matches", () => {
    const { dir, base } = seedRepo();
    writeRepoFile(dir, "packages/app/Pulumi.dev.yaml", "config:\n  changed: true\n");
    writeRepoFile(dir, "packages/base/src/index.ts", "export const value = 1;\n");
    commitAll(dir, "affect app dev and all base stacks");

    const result = runBundle({
      GITHUB_WORKSPACE: dir,
      GITHUB_EVENT_NAME: "push",
      GITHUB_EVENT_PATH: writeEvent({ before: base }),
    });

    expectOutputs(result, [appDev, baseDev, baseProd]);
    expect(result.stdout).toContain(`Diff mode: base=${base}, changed files=2, affected stacks=3`);
  });

  it("returns every filtered stack when a global dependency changes", () => {
    const { dir, base } = seedRepo();
    writeRepoFile(dir, "pnpm-lock.yaml", "lockfile\n");
    commitAll(dir, "update lockfile");

    const result = runBundle({
      GITHUB_WORKSPACE: dir,
      "INPUT_GLOBAL-DEPENDENCIES": "pnpm-lock.yaml\n",
      INPUT_STACKS: "**\n!other/*\n",
      GITHUB_EVENT_NAME: "push",
      GITHUB_EVENT_PATH: writeEvent({ before: base }),
    });

    expectOutputs(result, [appDev, appProd, baseDev, baseProd]);
  });

  it("returns every filtered stack when the executing workflow changes", () => {
    const { dir, base } = seedRepo();
    writeRepoFile(dir, ".github/workflows/pulumi-preview.yml", "name: preview\n");
    commitAll(dir, "edit workflow");

    const result = runBundle({
      GITHUB_WORKSPACE: dir,
      GITHUB_EVENT_NAME: "push",
      GITHUB_EVENT_PATH: writeEvent({ before: base }),
      GITHUB_WORKFLOW_REF: "acme/widgets/.github/workflows/pulumi-preview.yml@refs/heads/main",
    });

    expectOutputs(result, allStacks);
  });

  it("writes an empty match when no candidate stack is affected", () => {
    const { dir, base } = seedRepo();
    writeRepoFile(dir, "README.md", "changed\n");
    commitAll(dir, "edit readme");

    const result = runBundle(
      {
        GITHUB_EVENT_NAME: "push",
        GITHUB_EVENT_PATH: writeEvent({ before: base }),
      },
      { cwd: dir },
    );

    expectOutputs(result, []);
  });

  it("falls back to every filtered stack for workflow_dispatch", () => {
    const { dir } = seedRepo();
    writeRepoFile(dir, "README.md", "changed\n");
    commitAll(dir, "edit readme");

    const result = runBundle({
      GITHUB_WORKSPACE: dir,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      INPUT_STACKS: "**\n!other/*\n",
    });

    expectOutputs(result, [appDev, appProd, baseDev, baseProd]);
    expect(result.stdout).toContain(
      '::notice::Fallback mode (returning all 4 filtered stacks): event "workflow_dispatch" does not provide a diff base',
    );
  });

  it("lets an explicit base override the event diff", () => {
    const { dir, base } = seedRepo();
    writeRepoFile(dir, "packages/app/Pulumi.dev.yaml", "config:\n  changed: true\n");
    const middle = commitAll(dir, "stack config");
    writeRepoFile(dir, "README.md", "changed\n");
    commitAll(dir, "readme only");

    const overridden = runBundle({
      GITHUB_WORKSPACE: dir,
      INPUT_BASE: base,
      GITHUB_EVENT_NAME: "push",
      GITHUB_EVENT_PATH: writeEvent({ before: middle }),
    });
    expectOutputs(overridden, [appDev]);

    const fromEvent = runBundle({
      GITHUB_WORKSPACE: dir,
      GITHUB_EVENT_NAME: "push",
      GITHUB_EVENT_PATH: writeEvent({ before: middle }),
    });
    expectOutputs(fromEvent, []);
  });

  it("logs outputs to stdout when GITHUB_OUTPUT is unset", () => {
    const { dir } = seedRepo();
    const result = runBundle(
      {
        GITHUB_EVENT_NAME: "workflow_dispatch",
        INPUT_STACKS: "app-infra/*\n",
      },
      { cwd: dir, captureOutput: false },
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.output).toBe("");
    expect(result.stdout).toContain(
      '::notice::Fallback mode (returning all 2 filtered stacks): event "workflow_dispatch" does not provide a diff base\n',
    );
    expect(result.stdout).toContain(`stacks=${JSON.stringify([appDev, appProd])}\ncount=2\n`);
  });

  it("exits non-zero and writes a single ::error:: line when Pulumi.yaml has no name", () => {
    const dir = initRepo();
    writeRepoFile(dir, "packages/broken/Pulumi.yaml", "runtime: nodejs\n");
    writeRepoFile(dir, "packages/broken/Pulumi.dev.yaml", "config: {}\n");

    const result = runBundle({
      GITHUB_WORKSPACE: dir,
      GITHUB_EVENT_NAME: "workflow_dispatch",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toBe("");
    expect(result.output).toBe("");
    expect(result.stdout).toBe(
      '::error::affected-pulumi-stacks-action: Pulumi project file "packages/broken/Pulumi.yaml" is missing a valid top-level name\n',
    );
  });

  it("scans a repository checked out below the workspace via working-directory", () => {
    const workspace = makeTempDir();
    const dir = join(workspace, "infra-repo");
    mkdirSync(dir);
    git(dir, ["init", "-b", "main"]);
    writeProject(dir, "packages/app", "app-infra", ["dev", "prod"]);
    const base = commitAll(dir, "initial");
    writeRepoFile(dir, "packages/app/Pulumi.dev.yaml", "config:\n  changed: true\n");
    commitAll(dir, "change dev");

    const result = runBundle({
      GITHUB_WORKSPACE: workspace,
      "INPUT_WORKING-DIRECTORY": "infra-repo",
      INPUT_BASE: base,
    });

    expect(result.status).toBe(0);
    expect(parseGitHubOutput(result.output).stacks).toBe(JSON.stringify([appDev]));
  });

  it("skips directories listed in the ignore input", () => {
    const { dir } = seedRepo();
    writeRepoFile(dir, "tests/fixtures/broken/Pulumi.yaml", "runtime: nodejs\n");

    const result = runBundle({
      GITHUB_WORKSPACE: dir,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      INPUT_IGNORE: "**/fixtures/\npackages/other\n",
    });

    expect(result.status).toBe(0);
    expect(parseGitHubOutput(result.output).stacks).toBe(
      JSON.stringify([appDev, appProd, baseDev, baseProd]),
    );
  });

  it("supports stackConfigDir and keeps the output matrix schema limited to project, stack, and dir", () => {
    const dir = initRepo();
    writeRepoFile(
      dir,
      "packages/app/Pulumi.yaml",
      "name: app-infra\nruntime: nodejs\nstackConfigDir: stacks\n",
    );
    writeRepoFile(dir, "packages/app/stacks/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(dir, "packages/app/stacks/Pulumi.prod.yaml", "config: {}\n");
    const base = commitAll(dir, "initial");

    writeRepoFile(dir, "packages/app/stacks/Pulumi.dev.yaml", "config:\n  changed: true\n");
    commitAll(dir, "update dev stack config");

    const result = runBundle({
      GITHUB_WORKSPACE: dir,
      GITHUB_EVENT_NAME: "push",
      GITHUB_EVENT_PATH: writeEvent({ before: base }),
    });

    expectOutputs(result, [appDev]);
  });

  it("documents known discovery and workflow limitations in README.md", () => {
    const readmePath = fileURLToPath(new URL("../README.md", import.meta.url));
    const readme = readFileSync(readmePath, "utf8");

    expect(readme).toContain("## Limitations");
    expect(readme).toContain("stackConfigDir");
    expect(readme).toContain("GITHUB_WORKFLOW_REF");
    expect(readme).toContain("global-dependencies");
  });

  it("includes an MIT LICENSE file matching package.json", () => {
    const licensePath = fileURLToPath(new URL("../LICENSE", import.meta.url));
    expect(existsSync(licensePath)).toBe(true);

    const license = readFileSync(licensePath, "utf8");
    expect(license).toContain("MIT License");
    expect(license).toContain("Permission is hereby granted, free of charge");
  });
});
