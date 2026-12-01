import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vite-plus/test";
import { resolveDiff, resolveDiffBase } from "../src/diff.js";
import type { DiffResolution } from "../src/diff.js";

const tempDirs: string[] = [];
const hooksDir = mkdtempSync(join(tmpdir(), "pulumi-git-hooks-"));

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pulumi-diff-"));
  tempDirs.push(dir);
  return dir;
}

function writeRepoFile(root: string, relativePath: string, content: string): void {
  const absolute = join(root, ...relativePath.split("/"));
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, content);
}

function writeEvent(payload: unknown): string {
  const dir = makeTempDir();
  const file = join(dir, "event.json");
  writeFileSync(file, JSON.stringify(payload));
  return file;
}

function writeRawEvent(content: string): string {
  const dir = makeTempDir();
  const file = join(dir, "event.json");
  writeFileSync(file, content);
  return file;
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

function expectDiff(result: DiffResolution, base: string, changedFiles: readonly string[]): void {
  expect(result.mode).toBe("diff");
  if (result.mode !== "diff") {
    return;
  }

  expect(result.base).toBe(base);
  expect([...result.changedFiles].sort()).toEqual([...changedFiles].sort());
}

function expectFallback(result: DiffResolution, reasonPart: string): void {
  expect(result.mode).toBe("fallback");
  if (result.mode !== "fallback") {
    return;
  }

  expect(result.reason).toContain(reasonPart);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

afterAll(() => {
  rmSync(hooksDir, { recursive: true, force: true });
});

describe("resolveDiffBase", () => {
  it("uses a trimmed explicit base and ignores the event", () => {
    expect(
      resolveDiffBase({
        base: "  abc123  ",
        eventName: "workflow_dispatch",
        eventPath: join(makeTempDir(), "missing.json"),
      }),
    ).toEqual({ base: "abc123" });
  });

  it("falls back when the explicit base is an all-zero SHA", () => {
    const eventPath = writeEvent({
      pull_request: { base: { sha: "abc123" } },
    });

    expect(
      resolveDiffBase({
        base: "0000000000000000000000000000000000000000",
        eventName: "pull_request",
        eventPath,
      }),
    ).toEqual({ reason: "explicit base is an all-zero SHA" });
    expect(resolveDiffBase({ base: "0000" })).toEqual({
      reason: "explicit base is an all-zero SHA",
    });
  });

  it("falls back when the event name is missing or unsupported", () => {
    expect(resolveDiffBase({})).toEqual({ reason: "GitHub event name is missing" });
    expect(resolveDiffBase({ eventName: "" })).toEqual({
      reason: "GitHub event name is missing",
    });
    expect(resolveDiffBase({ eventName: "workflow_dispatch" })).toEqual({
      reason: 'event "workflow_dispatch" does not provide a diff base',
    });
    expect(resolveDiffBase({ eventName: "schedule", eventPath: "/tmp/event.json" })).toEqual({
      reason: 'event "schedule" does not provide a diff base',
    });
    expect(
      resolveDiffBase({ eventName: "pull_request_target", eventPath: "/tmp/event.json" }),
    ).toEqual({
      reason: 'event "pull_request_target" does not provide a diff base',
    });
  });

  it("falls back when the event path is missing, unreadable, or not JSON", () => {
    expect(resolveDiffBase({ eventName: "push" })).toEqual({
      reason: "GitHub event path is missing",
    });
    expect(resolveDiffBase({ eventName: "pull_request", eventPath: "" })).toEqual({
      reason: "GitHub event path is missing",
    });

    const missing = join(makeTempDir(), "missing.json");
    const missingResult = resolveDiffBase({ eventName: "push", eventPath: missing });
    expect(missingResult).toHaveProperty("reason");
    if ("reason" in missingResult) {
      expect(missingResult.reason).toContain("unable to read GitHub event payload");
      expect(missingResult.reason).toContain(missing);
    }

    const directory = makeTempDir();
    const directoryResult = resolveDiffBase({ eventName: "push", eventPath: directory });
    expect(directoryResult).toHaveProperty("reason");
    if ("reason" in directoryResult) {
      expect(directoryResult.reason).toContain("unable to read GitHub event payload");
    }

    const invalid = writeRawEvent("{");
    expect(resolveDiffBase({ eventName: "push", eventPath: invalid })).toEqual({
      reason: `GitHub event payload is not valid JSON: ${invalid}`,
    });
  });

  it("reads pull_request base SHA", () => {
    const sha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const eventPath = writeEvent({
      before: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      pull_request: { base: { sha: `  ${sha}  ` } },
    });

    expect(resolveDiffBase({ eventName: "pull_request", eventPath })).toEqual({ base: sha });
  });

  it("reads the merge_group base SHA and falls back when it is unusable", () => {
    const sha = "cccccccccccccccccccccccccccccccccccccccc";
    const eventPath = writeEvent({
      before: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      merge_group: { base_sha: sha, head_sha: "dddddddddddddddddddddddddddddddddddddddd" },
    });
    expect(resolveDiffBase({ eventName: "merge_group", eventPath })).toEqual({ base: sha });

    for (const payload of [{}, { merge_group: {} }, { merge_group: { base_sha: "" } }]) {
      expect(resolveDiffBase({ eventName: "merge_group", eventPath: writeEvent(payload) })).toEqual(
        { reason: "merge group base SHA is missing" },
      );
    }
    expect(resolveDiffBase({ eventName: "merge_group", eventPath: writeEvent([]) })).toEqual({
      reason: "merge group event payload is not an object",
    });
  });

  it("falls back for pull request payloads without a usable base SHA", () => {
    const notObjects: unknown[] = [null, [], "sha"];
    for (const payload of notObjects) {
      const eventPath = writeEvent(payload);
      expect(resolveDiffBase({ eventName: "pull_request", eventPath })).toEqual({
        reason: "pull request event payload is not an object",
      });
    }

    const missingSha: unknown[] = [
      {},
      { pull_request: {} },
      { pull_request: { base: {} } },
      { pull_request: { base: { sha: "" } } },
      { pull_request: { base: { sha: "   " } } },
      { pull_request: { base: { sha: 123 } } },
      { before: "abc123" },
    ];

    for (const payload of missingSha) {
      const eventPath = writeEvent(payload);
      expect(resolveDiffBase({ eventName: "pull_request", eventPath })).toEqual({
        reason: "pull request base SHA is missing",
      });
    }

    const allZero = writeEvent({
      pull_request: { base: { sha: "0000000" } },
    });
    expect(resolveDiffBase({ eventName: "pull_request", eventPath: allZero })).toEqual({
      reason: "pull request base SHA is an all-zero SHA",
    });
  });

  it("reads the push before SHA and ignores a pull request base", () => {
    const before = "cccccccccccccccccccccccccccccccccccccccc";
    const eventPath = writeEvent({
      before: ` ${before}\n`,
      pull_request: { base: { sha: "dddddddddddddddddddddddddddddddddddddddd" } },
    });

    expect(resolveDiffBase({ eventName: "push", eventPath })).toEqual({ base: before });
  });

  it("falls back for push payloads without a usable before SHA", () => {
    const payloads: unknown[] = [
      null,
      [],
      {},
      { before: "" },
      { before: "  " },
      { before: null },
      { pull_request: { base: { sha: "abc123" } } },
    ];

    for (const payload of payloads) {
      const eventPath = writeEvent(payload);
      const result = resolveDiffBase({ eventName: "push", eventPath });
      if (Array.isArray(payload) || payload === null) {
        expect(result).toEqual({ reason: "push event payload is not an object" });
        continue;
      }
      expect(result).toEqual({ reason: "push before SHA is missing" });
    }

    const allZero = writeEvent({ before: "0000000000000000000000000000000000000000" });
    expect(resolveDiffBase({ eventName: "push", eventPath: allZero })).toEqual({
      reason: "push before SHA is an all-zero SHA",
    });
  });
});

describe("resolveDiff", () => {
  it("lists committed changes between an explicit base and HEAD", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    const base = commitAll(repo, "initial");

    writeRepoFile(repo, "packages/app/src/index.ts", "export const value = 1;\n");
    writeRepoFile(repo, "packages/app/my file.txt", "space\n");
    commitAll(repo, "app change");

    expectDiff(resolveDiff({ cwd: repo, base }), base, [
      "packages/app/src/index.ts",
      "packages/app/my file.txt",
    ]);
  });

  it("resolves a branch name on another branch to the base commit SHA", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    const mainSha = commitAll(repo, "initial");

    git(repo, ["checkout", "-b", "feature"]);
    writeRepoFile(repo, "packages/app/Pulumi.dev.yaml", "config: {}\n");
    commitAll(repo, "stack config");

    expectDiff(resolveDiff({ cwd: repo, base: "main" }), mainSha, ["packages/app/Pulumi.dev.yaml"]);
    expectDiff(resolveDiff({ cwd: repo, base: `  ${mainSha.slice(0, 7)}  ` }), mainSha, [
      "packages/app/Pulumi.dev.yaml",
    ]);
  });

  it("excludes base-only commits via merge-base for explicit base and pull_request", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    commitAll(repo, "initial");

    git(repo, ["checkout", "-b", "feature"]);
    writeRepoFile(repo, "packages/app/Pulumi.dev.yaml", "config: {}\n");
    commitAll(repo, "feature change");

    git(repo, ["checkout", "main"]);
    writeRepoFile(repo, "packages/other/src/index.ts", "export const mainOnly = true;\n");
    const advancedMain = commitAll(repo, "main advances");

    git(repo, ["checkout", "feature"]);

    expectDiff(resolveDiff({ cwd: repo, base: "main" }), advancedMain, [
      "packages/app/Pulumi.dev.yaml",
    ]);

    const pullRequest = writeEvent({ pull_request: { base: { sha: advancedMain } } });
    expectDiff(
      resolveDiff({ cwd: repo, eventName: "pull_request", eventPath: pullRequest }),
      advancedMain,
      ["packages/app/Pulumi.dev.yaml"],
    );
  });

  it("keeps two-dot diff for push events so force-pushed dropped changes are still detected", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    const rootCommit = commitAll(repo, "initial");

    writeRepoFile(repo, "packages/dropped/src/index.ts", "export const dropped = true;\n");
    const beforeForcePush = commitAll(repo, "commit to be dropped");

    git(repo, ["reset", "--hard", rootCommit]);
    writeRepoFile(repo, "packages/app/Pulumi.dev.yaml", "config: {}\n");
    commitAll(repo, "replacement commit");

    const push = writeEvent({ before: beforeForcePush });
    expectDiff(resolveDiff({ cwd: repo, eventName: "push", eventPath: push }), beforeForcePush, [
      "packages/app/Pulumi.dev.yaml",
      "packages/dropped/src/index.ts",
    ]);
  });

  it("lets an explicit base override workflow_dispatch", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    const base = commitAll(repo, "initial");
    writeRepoFile(repo, ".env", "TOKEN=1\n");
    commitAll(repo, "env");

    expectDiff(
      resolveDiff({
        cwd: repo,
        base,
        eventName: "workflow_dispatch",
      }),
      base,
      [".env"],
    );
  });

  it("falls back when cwd is a subdirectory of the repository", () => {
    const repo = initRepo();
    writeRepoFile(repo, "infra/Pulumi.yaml", "name: infra\n");
    const base = commitAll(repo, "initial");
    writeRepoFile(repo, "infra/index.ts", "export {};\n");
    commitAll(repo, "change");

    expectFallback(
      resolveDiff({ cwd: join(repo, "infra"), base }),
      'working directory is "infra/" inside the repository, not the repository root',
    );
  });

  it("returns no changed files when base is HEAD", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    const head = commitAll(repo, "initial");

    expectDiff(resolveDiff({ cwd: repo, base: "HEAD" }), head, []);
  });

  it("reports both source and destination paths when a file is renamed across directories", () => {
    const repo = initRepo();
    writeRepoFile(
      repo,
      "packages/app/src/shared.ts",
      "export const sharedValue = 'keep-identical-for-rename-detection';\n",
    );
    const base = commitAll(repo, "initial");

    mkdirSync(join(repo, "packages/base/src"), { recursive: true });
    git(repo, ["mv", "packages/app/src/shared.ts", "packages/base/src/shared.ts"]);
    commitAll(repo, "move shared file to base");

    expectDiff(resolveDiff({ cwd: repo, base }), base, [
      "packages/app/src/shared.ts",
      "packages/base/src/shared.ts",
    ]);
  });

  it("resolves pull_request and push payloads and falls back on pull_request_target", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    const base = commitAll(repo, "initial");
    writeRepoFile(repo, "packages/base/src/main.ts", "export const ready = true;\n");
    commitAll(repo, "base project");

    const pullRequest = writeEvent({ pull_request: { base: { sha: base } } });
    expectDiff(
      resolveDiff({ cwd: repo, eventName: "pull_request", eventPath: pullRequest }),
      base,
      ["packages/base/src/main.ts"],
    );
    expect(
      resolveDiff({ cwd: repo, eventName: "pull_request_target", eventPath: pullRequest }),
    ).toEqual({
      mode: "fallback",
      reason: 'event "pull_request_target" does not provide a diff base',
    });

    const push = writeEvent({ before: base });
    expectDiff(resolveDiff({ cwd: repo, eventName: "push", eventPath: push }), base, [
      "packages/base/src/main.ts",
    ]);

    const mergeGroup = writeEvent({ merge_group: { base_sha: base } });
    expectDiff(resolveDiff({ cwd: repo, eventName: "merge_group", eventPath: mergeGroup }), base, [
      "packages/base/src/main.ts",
    ]);
  });

  it("falls back for workflow_dispatch, a missing event path, and an all-zero before SHA", () => {
    const repo = initRepo();
    writeRepoFile(repo, "README.md", "initial\n");
    commitAll(repo, "initial");

    expect(resolveDiff({ cwd: repo, eventName: "workflow_dispatch" })).toEqual({
      mode: "fallback",
      reason: 'event "workflow_dispatch" does not provide a diff base',
    });
    expect(resolveDiff({ cwd: repo, eventName: "push" })).toEqual({
      mode: "fallback",
      reason: "GitHub event path is missing",
    });

    const allZero = writeEvent({ before: "0000000000000000000000000000000000000000" });
    expect(resolveDiff({ cwd: repo, eventName: "push", eventPath: allZero })).toEqual({
      mode: "fallback",
      reason: "push before SHA is an all-zero SHA",
    });
    expect(
      resolveDiff({
        cwd: repo,
        base: "0000",
        eventName: "pull_request",
        eventPath: writeEvent({ pull_request: { base: { sha: "abc123" } } }),
      }),
    ).toEqual({
      mode: "fallback",
      reason: "explicit base is an all-zero SHA",
    });
  });

  it("falls back when the base commit is missing or the clone is shallow", () => {
    const origin = initRepo();
    writeRepoFile(origin, "README.md", "initial\n");
    const first = commitAll(origin, "initial");
    writeRepoFile(origin, "packages/app/src/index.ts", "export const value = 1;\n");
    commitAll(origin, "second");

    const missing = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    expectFallback(resolveDiff({ cwd: origin, base: missing }), missing);
    expectFallback(resolveDiff({ cwd: origin, base: missing }), "not reachable");

    const clone = makeTempDir();
    git(origin, ["clone", "--depth", "1", "--no-local", `file://${origin}`, clone]);
    expect(() => git(clone, ["rev-parse", "--verify", "--quiet", `${first}^{commit}`])).toThrow();
    expectFallback(resolveDiff({ cwd: clone, base: first }), "not reachable");
    expectFallback(resolveDiff({ cwd: clone, base: first }), first);
  });

  it("falls back when git cannot verify the base", () => {
    const repo = initRepo();
    expectFallback(resolveDiff({ cwd: repo, base: "HEAD" }), "not reachable");

    const missingDir = join(makeTempDir(), "missing-repo");
    expectFallback(resolveDiff({ cwd: missingDir, base: "HEAD" }), "not reachable");
  });
});
