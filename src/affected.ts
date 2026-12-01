import type { DiffResolution } from "./diff.js";
import { matchesGlobRules, parseGlobRules } from "./glob.js";
import { normalizeStacks } from "./types.js";
import type { PulumiStack } from "./types.js";

const STACK_CONFIG_FILE = /^Pulumi\.([^/]+)\.ya?ml$/;

export interface EvaluateAffectedInput {
  /** Candidate stacks (already filtered by `stacks` input). */
  readonly stacks: readonly PulumiStack[];
  /** Diff resolution result from `resolveDiff`. */
  readonly diff: DiffResolution;
  /** Newline-separated glob patterns from `global-dependencies` input. */
  readonly globalDependencies?: string;
  /** `GITHUB_WORKFLOW_REF` environment variable value. */
  readonly workflowRef?: string;
}

/**
 * Extracts repo-relative workflow path from `GITHUB_WORKFLOW_REF`.
 * Example: "owner/repo/.github/workflows/ci.yml@refs/heads/main" -> ".github/workflows/ci.yml".
 * Returns undefined if missing or malformed.
 */
export function parseWorkflowPath(workflowRef?: string): string | undefined {
  const trimmed = workflowRef?.trim() ?? "";
  if (trimmed.length === 0) {
    return undefined;
  }

  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0) {
    return undefined;
  }

  const repoPath = stripLeadingDotSlash(trimmed.slice(0, atIndex));
  const segments = repoPath.split("/");
  if (segments.length < 3) {
    return undefined;
  }

  const remainder = stripLeadingDotSlash(segments.slice(2).join("/"));
  if (remainder.length === 0) {
    return undefined;
  }

  return remainder;
}

/** Evaluates which eligible candidate stacks are affected by the diff. */
export function evaluateAffectedStacks(input: EvaluateAffectedInput): PulumiStack[] {
  const candidates = normalizeStacks(input.stacks);
  if (input.diff.mode === "fallback") {
    return candidates;
  }

  if (input.diff.changedFiles.length === 0) {
    return [];
  }

  const globalRules = input.globalDependencies ? parseGlobRules(input.globalDependencies) : [];
  const workflowPath = parseWorkflowPath(input.workflowRef);
  const changedFiles = input.diff.changedFiles.map((file) => normalizeRepoPath(file));

  for (const changedFile of changedFiles) {
    const matchesWorkflow = workflowPath !== undefined && changedFile === workflowPath;
    const matchesGlobal = globalRules.length > 0 && matchesGlobRules(changedFile, globalRules);
    if (matchesWorkflow || matchesGlobal) {
      return candidates;
    }
  }

  const grouped = groupByProject(candidates);
  const affected: PulumiStack[] = [];

  for (const changedFile of changedFiles) {
    for (const group of grouped.values()) {
      const configRelPath = relativeToProject(group.configDir, changedFile);
      if (configRelPath !== undefined) {
        const changedStack = STACK_CONFIG_FILE.exec(configRelPath)?.[1];
        if (changedStack !== undefined) {
          // A stack config selects only that stack. A name absent from the filtered
          // candidates must not pull in sibling stacks, and must not fall through
          // to the project directory (even when stackConfigDir lives inside it).
          for (const stack of group.stacks) {
            if (stack.stack === changedStack) {
              affected.push(stack);
            }
          }
          continue;
        }
      }

      const projectRelPath = relativeToProject(group.dir, changedFile);
      if (projectRelPath !== undefined) {
        for (const stack of group.stacks) {
          affected.push(stack);
        }
      }
    }
  }

  return normalizeStacks(affected);
}

interface ProjectGroup {
  readonly dir: string;
  readonly configDir: string;
  readonly stacks: PulumiStack[];
}

function groupByProject(stacks: readonly PulumiStack[]): Map<string, ProjectGroup> {
  const grouped = new Map<string, ProjectGroup>();

  for (const stack of stacks) {
    const configDir = stack.stackConfigDir ?? stack.dir;
    const key = `${stack.dir}\0${configDir}`;
    const existing = grouped.get(key);
    if (existing === undefined) {
      grouped.set(key, { dir: stack.dir, configDir, stacks: [stack] });
      continue;
    }
    existing.stacks.push(stack);
  }

  return grouped;
}

function relativeToProject(dir: string, changedFile: string): string | undefined {
  if (dir === ".") {
    return changedFile;
  }

  const prefix = `${dir}/`;
  if (!changedFile.startsWith(prefix)) {
    return undefined;
  }

  return changedFile.slice(prefix.length);
}

function normalizeRepoPath(filePath: string): string {
  let normalized = filePath.replaceAll("\\", "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

function stripLeadingDotSlash(filePath: string): string {
  let normalized = filePath;
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}
