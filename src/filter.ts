import { matchesGlobRules, parseGlobRules } from "./glob.js";
import { normalizeStacks } from "./types.js";
import type { PulumiStack } from "./types.js";

export const DEFAULT_STACKS_FILTER = "**";

/** Filters stacks by evaluating `patternsInput` (defaults to "**" when undefined or whitespace-only)
 * against `${stack.project}/${stack.stack}`, returning normalized (deduplicated & sorted) stacks.
 */
export function filterStacks(
  stacks: readonly PulumiStack[],
  patternsInput?: string,
): PulumiStack[] {
  const input =
    patternsInput === undefined || patternsInput.trim().length === 0
      ? DEFAULT_STACKS_FILTER
      : patternsInput;
  const rules = parseGlobRules(input);
  const selected: PulumiStack[] = [];

  for (const stack of stacks) {
    if (matchesGlobRules(`${stack.project}/${stack.stack}`, rules)) {
      selected.push(stack);
    }
  }

  return normalizeStacks(selected);
}
