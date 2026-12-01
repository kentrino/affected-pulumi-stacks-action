import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach } from "vite-plus/test";

// Importing this module registers the cleanup hooks below for the importing test file.
const tempDirs: string[] = [];
const hooksDir = mkdtempSync(join(tmpdir(), "pulumi-action-hooks-"));

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

afterAll(() => {
  rmSync(hooksDir, { recursive: true, force: true });
});

/** Creates a temporary directory that is removed after the current test. */
export function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pulumi-action-"));
  tempDirs.push(dir);
  return dir;
}

/** Writes `content` to a POSIX `relativePath` under `root`, creating parent directories. */
export function writeRepoFile(root: string, relativePath: string, content: string): void {
  const absolute = join(root, ...relativePath.split("/"));
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, content);
}

/** Runs git with a fixed identity and no user hooks or signing, isolated from the developer's config. */
export function git(cwd: string, args: readonly string[]): string {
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

/** Creates an empty repository on `main` in a temporary directory. */
export function initRepo(): string {
  const dir = makeTempDir();
  git(dir, ["init", "-b", "main"]);
  return dir;
}

/** Commits every change in `dir` and returns the new HEAD SHA. */
export function commitAll(dir: string, message: string): string {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]).trim();
}

/** Writes a GitHub event payload to a temporary file and returns its path. */
export function writeEvent(payload: unknown): string {
  const file = join(makeTempDir(), "event.json");
  writeFileSync(file, JSON.stringify(payload));
  return file;
}
