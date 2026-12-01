export interface PulumiStack {
  readonly project: string;
  readonly stack: string;
  /** Repo-relative POSIX path to the project directory ("." for root, "packages/app" for nested). */
  readonly dir: string;
  /** Optional repo-relative POSIX path to the stack config directory when `stackConfigDir` is configured and differs from `dir`. */
  readonly stackConfigDir?: string;
}

export interface GlobRule {
  readonly pattern: string;
  readonly negated: boolean;
}

/** Deterministic code-unit comparator: project -> stack -> dir. */
export function compareStacks(a: PulumiStack, b: PulumiStack): number {
  return (
    compareCodeUnits(a.project, b.project) ||
    compareCodeUnits(a.stack, b.stack) ||
    compareCodeUnits(a.dir, b.dir)
  );
}

/** Deduplicates stacks (by project, stack, dir) and sorts deterministically via compareStacks. */
export function normalizeStacks(stacks: readonly PulumiStack[]): PulumiStack[] {
  const unique: PulumiStack[] = [];
  const seen = new Set<string>();

  for (const stack of stacks) {
    const key = `${stack.project}\0${stack.stack}\0${stack.dir}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(stack);
  }

  return unique.sort(compareStacks);
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}
