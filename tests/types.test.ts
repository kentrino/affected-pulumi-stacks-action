import { describe, expect, it } from "vite-plus/test";
import { compareStacks, normalizeStacks } from "../src/types.js";
import type { PulumiStack } from "../src/types.js";

function stack(project: string, stackName: string, dir: string): PulumiStack {
  return { project, stack: stackName, dir };
}

describe("compareStacks", () => {
  it("orders by project, then stack, then dir using code units", () => {
    const byProject = compareStacks(stack("a", "z", "z"), stack("b", "a", "a"));
    const byStack = compareStacks(stack("app", "dev", "z"), stack("app", "prod", "a"));
    const byDir = compareStacks(
      stack("app", "dev", "packages/a"),
      stack("app", "dev", "packages/b"),
    );
    const equal = compareStacks(
      stack("app", "dev", "packages/a"),
      stack("app", "dev", "packages/a"),
    );

    expect(byProject).toBeLessThan(0);
    expect(byStack).toBeLessThan(0);
    expect(byDir).toBeLessThan(0);
    expect(equal).toBe(0);
    expect(compareStacks(stack("b", "a", "a"), stack("a", "z", "z"))).toBeGreaterThan(0);
  });
});

describe("normalizeStacks", () => {
  it("deduplicates by project, stack, and dir and sorts deterministically", () => {
    const input = [
      stack("zeta", "prod", "packages/zeta"),
      stack("alpha", "prod", "packages/alpha"),
      stack("alpha", "dev", "packages/alpha"),
      stack("alpha", "dev", "packages/alpha"),
      stack("alpha", "dev", "other/alpha"),
    ];
    const snapshot = input.map((entry) => ({ ...entry }));

    expect(normalizeStacks(input)).toEqual([
      stack("alpha", "dev", "other/alpha"),
      stack("alpha", "dev", "packages/alpha"),
      stack("alpha", "prod", "packages/alpha"),
      stack("zeta", "prod", "packages/zeta"),
    ]);
    expect(input).toEqual(snapshot);
  });
});
