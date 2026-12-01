import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Node's 1 MiB default overflows on diffs touching tens of thousands of files. */
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
const ALL_ZERO_SHA = /^[0]+$/;
const SUPPORTED_EVENTS = new Set(["merge_group", "pull_request", "push"]);

export type DiffResolution =
  | {
      readonly mode: "diff";
      readonly base: string;
      readonly changedFiles: readonly string[];
    }
  | {
      readonly mode: "fallback";
      readonly reason: string;
    };

export interface DiffContext {
  /** Repository working directory (passed as cwd to git). */
  readonly cwd: string;
  /** Explicit `base` input from the user (optional). */
  readonly base?: string;
  /** `GITHUB_EVENT_NAME` value. */
  readonly eventName?: string;
  /** `GITHUB_EVENT_PATH` value. */
  readonly eventPath?: string;
}

type ResolvedBase = { readonly base: string } | { readonly reason: string };

/** Resolves the Git diff base ref/SHA from explicit `base` input or GitHub Actions event JSON. */
export function resolveDiffBase(
  context: Pick<DiffContext, "base" | "eventName" | "eventPath">,
): ResolvedBase {
  const explicitBase = context.base?.trim();
  if (explicitBase !== undefined && explicitBase.length > 0) {
    return normalizeCommitRef(explicitBase, "explicit base");
  }

  const eventName = context.eventName;
  if (eventName === undefined || eventName.length === 0) {
    return { reason: "GitHub event name is missing" };
  }

  if (!SUPPORTED_EVENTS.has(eventName)) {
    return { reason: `event "${eventName}" does not provide a diff base` };
  }

  const eventPath = context.eventPath;
  if (eventPath === undefined || eventPath.length === 0) {
    return { reason: "GitHub event path is missing" };
  }

  const payload = readEventPayload(eventPath);
  if ("reason" in payload) {
    return payload;
  }

  if (eventName === "push") {
    return resolvePushBase(payload.value);
  }

  if (eventName === "merge_group") {
    return resolveMergeGroupBase(payload.value);
  }

  return resolvePullRequestBase(payload.value);
}

/** Computes changed repo-relative POSIX file paths between resolved base and HEAD, or enters fallback mode. */
export function resolveDiff(context: DiffContext): DiffResolution {
  const resolvedBase = resolveDiffBase(context);
  if ("reason" in resolvedBase) {
    return { mode: "fallback", reason: resolvedBase.reason };
  }

  let resolvedSha: string;
  try {
    resolvedSha = execGit(context.cwd, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${resolvedBase.base}^{commit}`,
    ]).trim();
  } catch (error) {
    return {
      mode: "fallback",
      reason: `base commit "${resolvedBase.base}" is not reachable: ${errorMessage(error)}`,
    };
  }

  if (resolvedSha.length === 0) {
    return {
      mode: "fallback",
      reason: `base commit "${resolvedBase.base}" is not reachable`,
    };
  }

  // Git reports paths relative to the repository root, while discovered stack
  // directories are relative to `cwd`. They only line up when `cwd` is the root.
  let prefix: string;
  try {
    prefix = execGit(context.cwd, ["rev-parse", "--show-prefix"]).trim();
  } catch (error) {
    return {
      mode: "fallback",
      reason: `unable to locate the repository root: ${errorMessage(error)}`,
    };
  }

  if (prefix.length > 0) {
    return {
      mode: "fallback",
      reason: `working directory is "${prefix}" inside the repository, not the repository root`,
    };
  }

  // Push events without an explicit base keep a two-dot diff so commits dropped
  // by a force-push still appear. Pull requests and an explicit base use a
  // three-dot merge-base diff so commits that landed only on the base branch
  // after branching do not show up as changes.
  const explicitBase = context.base?.trim();
  const diffRevisions =
    (explicitBase === undefined || explicitBase.length === 0) && context.eventName === "push"
      ? [resolvedSha, "HEAD"]
      : [`${resolvedSha}...HEAD`];

  let diffOutput: string;
  try {
    diffOutput = execGit(context.cwd, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      ...diffRevisions,
    ]);
  } catch (error) {
    return {
      mode: "fallback",
      reason: `git diff against "${resolvedSha}" failed: ${errorMessage(error)}`,
    };
  }

  return {
    mode: "diff",
    base: resolvedSha,
    changedFiles: parseDiffPaths(diffOutput),
  };
}

function resolvePushBase(payload: unknown): ResolvedBase {
  if (!isRecord(payload)) {
    return { reason: "push event payload is not an object" };
  }

  return normalizeCommitRef(payload.before, "push before SHA");
}

function resolvePullRequestBase(payload: unknown): ResolvedBase {
  if (!isRecord(payload)) {
    return { reason: "pull request event payload is not an object" };
  }

  const pullRequest = payload.pull_request;
  const base = isRecord(pullRequest) ? pullRequest.base : undefined;
  const sha = isRecord(base) ? base.sha : undefined;
  return normalizeCommitRef(sha, "pull request base SHA");
}

function resolveMergeGroupBase(payload: unknown): ResolvedBase {
  if (!isRecord(payload)) {
    return { reason: "merge group event payload is not an object" };
  }

  const mergeGroup = payload.merge_group;
  const sha = isRecord(mergeGroup) ? mergeGroup.base_sha : undefined;
  return normalizeCommitRef(sha, "merge group base SHA");
}

function normalizeCommitRef(value: unknown, label: string): ResolvedBase {
  if (typeof value !== "string") {
    return { reason: `${label} is missing` };
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { reason: `${label} is missing` };
  }

  if (ALL_ZERO_SHA.test(trimmed)) {
    return { reason: `${label} is an all-zero SHA` };
  }

  return { base: trimmed };
}

function readEventPayload(
  eventPath: string,
): { readonly value: unknown } | { readonly reason: string } {
  let content: string;
  try {
    content = readFileSync(eventPath, "utf8");
  } catch (error) {
    return {
      reason: `unable to read GitHub event payload at "${eventPath}": ${errorMessage(error)}`,
    };
  }

  try {
    return { value: JSON.parse(content) as unknown };
  } catch {
    return { reason: `GitHub event payload is not valid JSON: ${eventPath}` };
  }
}

function execGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: GIT_MAX_BUFFER,
  });
}

/** Splits `git diff -z` output. Git already prints repo-relative paths with `/` separators on every platform. */
function parseDiffPaths(output: string): string[] {
  return output.split("\0").filter((entry) => entry.length > 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "unknown error";
}
