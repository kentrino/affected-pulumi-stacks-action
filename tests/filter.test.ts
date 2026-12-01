import { describe, expect, it } from "vite-plus/test";
import { filterStacks } from "../src/filter.js";
import type { PulumiStack } from "../src/types.js";

const stacks: readonly PulumiStack[] = [
  { project: "zeta", stack: "prod", dir: "packages/zeta" },
  { project: "bootstrap", stack: "prod", dir: "bootstrap" },
  { project: "app-infra", stack: "prod", dir: "packages/app" },
  { project: "app-infra", stack: "dev", dir: "packages/app" },
  { project: "bootstrap", stack: "dev", dir: "bootstrap" },
  { project: "base", stack: "prod", dir: "packages/base" },
  { project: "app-infra", stack: "dev", dir: "packages/app" },
];

describe("filterStacks", () => {
  it("defaults to ** for omitted, empty, and whitespace-only input", () => {
    const expected = [
      { project: "app-infra", stack: "dev", dir: "packages/app" },
      { project: "app-infra", stack: "prod", dir: "packages/app" },
      { project: "base", stack: "prod", dir: "packages/base" },
      { project: "bootstrap", stack: "dev", dir: "bootstrap" },
      { project: "bootstrap", stack: "prod", dir: "bootstrap" },
      { project: "zeta", stack: "prod", dir: "packages/zeta" },
    ];

    expect(filterStacks(stacks)).toEqual(expected);
    expect(filterStacks(stacks, "")).toEqual(expected);
    expect(filterStacks(stacks, " \n\t\r\n ")).toEqual(expected);
  });

  it("applies inclusion globs", () => {
    expect(filterStacks(stacks, "app-infra/*\nbase/*\n")).toEqual([
      { project: "app-infra", stack: "dev", dir: "packages/app" },
      { project: "app-infra", stack: "prod", dir: "packages/app" },
      { project: "base", stack: "prod", dir: "packages/base" },
    ]);
  });

  it("applies project-level and stack-level exclusions", () => {
    expect(filterStacks(stacks, "**\n!bootstrap/*\n!app-infra/dev\n")).toEqual([
      { project: "app-infra", stack: "prod", dir: "packages/app" },
      { project: "base", stack: "prod", dir: "packages/base" },
      { project: "zeta", stack: "prod", dir: "packages/zeta" },
    ]);
  });

  it("re-includes a stack when a later rule matches", () => {
    expect(filterStacks(stacks, "**\n!bootstrap/*\nbootstrap/dev\n")).toEqual([
      { project: "app-infra", stack: "dev", dir: "packages/app" },
      { project: "app-infra", stack: "prod", dir: "packages/app" },
      { project: "base", stack: "prod", dir: "packages/base" },
      { project: "bootstrap", stack: "dev", dir: "bootstrap" },
      { project: "zeta", stack: "prod", dir: "packages/zeta" },
    ]);
  });

  it("trims blank lines and ./ prefixes while excluding only negated stacks when every rule is negated", () => {
    expect(filterStacks(stacks, "\n  !./bootstrap/* \r\n\n")).toEqual([
      { project: "app-infra", stack: "dev", dir: "packages/app" },
      { project: "app-infra", stack: "prod", dir: "packages/app" },
      { project: "base", stack: "prod", dir: "packages/base" },
      { project: "zeta", stack: "prod", dir: "packages/zeta" },
    ]);
  });

  it("keeps distinct directories when project and stack names match", () => {
    const shared: readonly PulumiStack[] = [
      { project: "shared", stack: "dev", dir: "b" },
      { project: "shared", stack: "dev", dir: "a" },
      { project: "shared", stack: "dev", dir: "a" },
    ];

    expect(filterStacks(shared, "shared/dev")).toEqual([
      { project: "shared", stack: "dev", dir: "a" },
      { project: "shared", stack: "dev", dir: "b" },
    ]);
  });
});
