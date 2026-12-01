import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";

const originalEnv = { ...process.env };
const tempDirs: string[] = [];
const hooksDir = mkdtempSync(join(tmpdir(), "pulumi-index-hooks-"));

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pulumi-index-"));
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

function initProjectRepo(): { readonly dir: string; readonly base: string } {
  const dir = makeTempDir();
  git(dir, ["init", "-b", "main"]);
  writeRepoFile(dir, "packages/app/Pulumi.yaml", "name: app-infra\nruntime: nodejs\n");
  writeRepoFile(dir, "packages/app/Pulumi.dev.yaml", "config: {}\n");
  writeRepoFile(dir, "packages/app/Pulumi.prod.yaml", "config: {}\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "initial"]);
  const base = git(dir, ["rev-parse", "HEAD"]).trim();
  return { dir, base };
}

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, originalEnv);
}

afterEach(() => {
  restoreEnv();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

afterAll(() => {
  rmSync(hooksDir, { recursive: true, force: true });
});

describe("entrypoint import", () => {
  it("does not execute main when the module is imported", async () => {
    delete process.env.GITHUB_OUTPUT;
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exitCode = process.exitCode;

    const loaded = await import("../src/index.js");

    expect(loaded.run).toEqual(expect.any(Function));
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(exitCode);

    stdout.mockRestore();
    stderr.mockRestore();
  });
});

describe("run logging", () => {
  it("logs diff mode, base SHA, changed file count, and affected stack count", async () => {
    const { dir, base } = initProjectRepo();
    writeRepoFile(dir, "packages/app/Pulumi.dev.yaml", "config:\n  changed: true\n");
    writeRepoFile(dir, "README.md", "updated\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-m", "update dev"]);

    const outputPath = join(makeTempDir(), "github_output.txt");
    writeFileSync(outputPath, "");

    process.env.GITHUB_WORKSPACE = dir;
    process.env.GITHUB_OUTPUT = outputPath;
    process.env.INPUT_BASE = base;
    delete process.env.GITHUB_EVENT_NAME;
    delete process.env.GITHUB_EVENT_PATH;

    let captured = "";
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      captured += String(chunk);
      return true;
    });

    try {
      const { run } = await import("../src/index.js");
      const outputs = run();
      expect(outputs.count).toBe("1");
    } finally {
      stdout.mockRestore();
    }

    expect(captured).toContain(`Diff mode: base=${base}, changed files=2, affected stacks=1`);
    expect(captured).not.toContain("::notice::");
    expect(captured).not.toContain("::warning::");
  });

  it("logs a ::notice:: annotation with the fallback reason when entering fallback mode", async () => {
    const { dir } = initProjectRepo();
    const outputPath = join(makeTempDir(), "github_output.txt");
    writeFileSync(outputPath, "");

    process.env.GITHUB_WORKSPACE = dir;
    process.env.GITHUB_OUTPUT = outputPath;
    process.env.GITHUB_EVENT_NAME = "workflow_dispatch";
    delete process.env.INPUT_BASE;
    delete process.env.GITHUB_EVENT_PATH;

    let captured = "";
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      captured += String(chunk);
      return true;
    });

    try {
      const { run } = await import("../src/index.js");
      const outputs = run();
      expect(outputs.count).toBe("2");
    } finally {
      stdout.mockRestore();
    }

    expect(captured).toContain(
      '::notice::Fallback mode (returning all 2 filtered stacks): event "workflow_dispatch" does not provide a diff base',
    );
  });

  it("escapes newlines and percent signs in ::notice:: fallback reasons", async () => {
    const { dir } = initProjectRepo();
    const outputPath = join(makeTempDir(), "github_output.txt");
    writeFileSync(outputPath, "");

    process.env.GITHUB_WORKSPACE = dir;
    process.env.GITHUB_OUTPUT = outputPath;
    process.env.INPUT_BASE = "nonexistent-ref-100%";
    delete process.env.GITHUB_EVENT_NAME;
    delete process.env.GITHUB_EVENT_PATH;

    let captured = "";
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      captured += String(chunk);
      return true;
    });

    try {
      const { run } = await import("../src/index.js");
      run();
    } finally {
      stdout.mockRestore();
    }

    const noticeLine = captured
      .split("\n")
      .find((line) => line.startsWith("::notice::Fallback mode"));
    expect(noticeLine).toBeDefined();
    expect(noticeLine).toContain("nonexistent-ref-100%25");
    expect(captured.trimEnd().split("\n")).toHaveLength(1);
  });

  it("logs a ::warning:: annotation when a stackConfigDir cannot be read", async () => {
    const { dir } = initProjectRepo();
    writeRepoFile(dir, "packages/broken/Pulumi.yaml", "name: broken\nstackConfigDir: nope\n");
    const outputPath = join(makeTempDir(), "github_output.txt");
    writeFileSync(outputPath, "");

    process.env.GITHUB_WORKSPACE = dir;
    process.env.GITHUB_OUTPUT = outputPath;
    process.env.GITHUB_EVENT_NAME = "workflow_dispatch";
    delete process.env.INPUT_BASE;
    delete process.env.GITHUB_EVENT_PATH;

    let captured = "";
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      captured += String(chunk);
      return true;
    });

    try {
      const { run } = await import("../src/index.js");
      expect(run().count).toBe("2");
    } finally {
      stdout.mockRestore();
    }

    expect(captured).toContain(
      '::warning::Pulumi project "broken" (packages/broken/Pulumi.yaml) sets stackConfigDir "nope", which cannot be read',
    );
  });
});
