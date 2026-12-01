import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { discoverStacks, parseProjectName, parseStackConfigDir } from "../src/discovery.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pulumi-discovery-"));
  tempDirs.push(dir);
  return dir;
}

function writeRepoFile(root: string, relativePath: string, content: string): void {
  const absolute = join(root, ...relativePath.split("/"));
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, content);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseProjectName", () => {
  it("reads an unquoted name and keeps a hash that is not a comment", () => {
    expect(parseProjectName("name: app-infra\nruntime: nodejs\n")).toBe("app-infra");
    expect(parseProjectName("name:app-infra")).toBe("app-infra");
    expect(parseProjectName("name: foo#bar\n")).toBe("foo#bar");
  });

  it("strips unquoted trailing comments only when # is preceded by whitespace", () => {
    expect(parseProjectName("name: app-infra # production project\n")).toBe("app-infra");
    expect(parseProjectName("name: app-infra\t# tab comment\n")).toBe("app-infra");
    expect(parseProjectName("name: # comment only\n")).toBeUndefined();
    expect(parseProjectName("name:   \n")).toBeUndefined();
  });

  it("parses single-quoted names, escaped quotes, and trailing comments", () => {
    expect(parseProjectName("name: 'app-infra'\n")).toBe("app-infra");
    expect(parseProjectName("name: 'it''s fine' # comment\n")).toBe("it's fine");
    expect(parseProjectName("name: 'foo # bar'\n")).toBe("foo # bar");
    expect(parseProjectName("name: ''\n")).toBeUndefined();
    expect(parseProjectName("name: 'unterminated\n")).toBeUndefined();
  });

  it("parses double-quoted names, basic escapes, and trailing comments", () => {
    expect(parseProjectName('name: "app-infra"\n')).toBe("app-infra");
    expect(parseProjectName('name: "say \\"hi\\"" # comment\n')).toBe('say "hi"');
    expect(parseProjectName('name: "a\\\\b"\n')).toBe("a\\b");
    expect(parseProjectName('name: "a\\nb\\t/"\n')).toBe("a\nb\t/");
    expect(parseProjectName('name: "foo # bar" # real\n')).toBe("foo # bar");
    expect(parseProjectName('name: ""\n')).toBeUndefined();
    expect(parseProjectName('name: "unterminated\n')).toBeUndefined();
  });

  it("ignores comments, indentation, and nested name keys", () => {
    const yaml = [
      "---",
      "# name: commented-out",
      "name: app-infra",
      "runtime:",
      "  name: nodejs",
      "  options:",
      "    typescript: true",
      "config:",
      "  name: nested-name",
      "",
    ].join("\n");

    expect(parseProjectName(yaml)).toBe("app-infra");
    expect(parseProjectName("  name: indented\n")).toBeUndefined();
    expect(parseProjectName("\tname: indented\n")).toBeUndefined();
    expect(parseProjectName("# just a comment\nruntime: nodejs\n")).toBeUndefined();
    expect(parseProjectName("")).toBeUndefined();
  });

  it("handles CRLF newlines and a leading BOM", () => {
    expect(parseProjectName("name: app-infra\r\nruntime: nodejs\r\n")).toBe("app-infra");
    expect(parseProjectName("\uFEFFname: app-infra\n")).toBe("app-infra");
  });

  it("returns the first top-level name", () => {
    expect(parseProjectName("name: first\nname: second\n")).toBe("first");
  });
});

describe("parseStackConfigDir", () => {
  it("reads top-level stackConfigDir values and ignores nested keys", () => {
    expect(parseStackConfigDir("name: app\nstackConfigDir: stacks\n")).toBe("stacks");
    expect(parseStackConfigDir("name: app\nstackConfigDir: 'config/stacks' # comment\n")).toBe(
      "config/stacks",
    );
    expect(parseStackConfigDir('name: app\nstackConfigDir: "../shared-stacks"\n')).toBe(
      "../shared-stacks",
    );
    expect(parseStackConfigDir("name: app\nconfig:\n  stackConfigDir: nested\n")).toBeUndefined();
    expect(parseStackConfigDir("name: app\nruntime: nodejs\n")).toBeUndefined();
  });
});

describe("discoverStacks", () => {
  it("discovers a single project at the repository root", () => {
    const root = makeTempDir();
    writeRepoFile(root, "Pulumi.yaml", "name: app-infra\nruntime: nodejs\n");
    writeRepoFile(root, "Pulumi.prod.yaml", "config: {}\n");
    writeRepoFile(root, "Pulumi.dev.yaml", "config: {}\n");

    expect(discoverStacks(root)).toEqual([
      { project: "app-infra", stack: "dev", dir: "." },
      { project: "app-infra", stack: "prod", dir: "." },
    ]);
  });

  it("discovers nested monorepo projects and uses the Pulumi name rather than the directory", () => {
    const root = makeTempDir();
    writeRepoFile(root, "packages/app/Pulumi.yaml", "name: app-infra\nruntime:\n  name: nodejs\n");
    writeRepoFile(root, "packages/app/Pulumi.prod.yaml", "config: {}\n");
    writeRepoFile(root, "packages/app/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(root, "packages/base/Pulumi.yaml", "name: base-infra\n");
    writeRepoFile(root, "packages/base/Pulumi.prod.yaml", "config: {}\n");
    writeRepoFile(root, "packages/orphan/Pulumi.dev.yaml", "config: {}\n");

    expect(discoverStacks(root)).toEqual([
      { project: "app-infra", stack: "dev", dir: "packages/app" },
      { project: "app-infra", stack: "prod", dir: "packages/app" },
      { project: "base-infra", stack: "prod", dir: "packages/base" },
    ]);
  });

  it("accepts Pulumi.yml and Pulumi.<stack>.yml", () => {
    const root = makeTempDir();
    writeRepoFile(root, "infra/Pulumi.yml", "name: 'legacy-infra' # comment\n");
    writeRepoFile(root, "infra/Pulumi.staging.yml", "config: {}\n");

    expect(discoverStacks(root)).toEqual([
      { project: "legacy-infra", stack: "staging", dir: "infra" },
    ]);
  });

  it("prefers Pulumi.yaml over Pulumi.yml and deduplicates yaml/yml stack files", () => {
    const root = makeTempDir();
    writeRepoFile(root, "Pulumi.yml", "name: from-yml\n");
    writeRepoFile(root, "Pulumi.yaml", "name: from-yaml\n");
    writeRepoFile(root, "Pulumi.dev.yml", "config: {}\n");
    writeRepoFile(root, "Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(root, "Pulumi.prod.yml", "config: {}\n");

    expect(discoverStacks(root)).toEqual([
      { project: "from-yaml", stack: "dev", dir: "." },
      { project: "from-yaml", stack: "prod", dir: "." },
    ]);
  });

  it("skips .git and node_modules and does not follow symlinks", () => {
    const root = makeTempDir();
    const outside = makeTempDir();
    writeRepoFile(root, "packages/app/Pulumi.yaml", "name: app-infra\n");
    writeRepoFile(root, "packages/app/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(root, ".git/Pulumi.yaml", "name: git-internal\n");
    writeRepoFile(root, ".git/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(root, "node_modules/dep/Pulumi.yaml", "name: dependency\n");
    writeRepoFile(root, "node_modules/dep/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(outside, "Pulumi.yaml", "name: outside\n");
    writeRepoFile(outside, "Pulumi.dev.yaml", "config: {}\n");
    symlinkSync(outside, join(root, "linked"), "dir");
    symlinkSync(join(outside, "Pulumi.yaml"), join(root, "Pulumi.yaml"));

    expect(discoverStacks(root)).toEqual([
      { project: "app-infra", stack: "dev", dir: "packages/app" },
    ]);
  });

  it("uses a caller-supplied ignore list instead of the defaults", () => {
    const root = makeTempDir();
    writeRepoFile(root, "vendor/Pulumi.yaml", "name: vendored\n");
    writeRepoFile(root, "vendor/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(root, ".git/Pulumi.yaml", "name: git-internal\n");
    writeRepoFile(root, ".git/Pulumi.dev.yaml", "config: {}\n");

    expect(discoverStacks(root, { ignoreDirs: ["vendor"] })).toEqual([
      { project: "git-internal", stack: "dev", dir: ".git" },
    ]);
  });

  it("skips directories matched by ignore patterns without reading their project files", () => {
    const root = makeTempDir();
    writeRepoFile(root, "packages/app/Pulumi.yaml", "name: app\n");
    writeRepoFile(root, "packages/app/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(root, "packages/app/tests/fixtures/broken/Pulumi.yaml", "runtime: nodejs\n");
    writeRepoFile(root, "templates/starter/Pulumi.yaml", "name: starter\n");
    writeRepoFile(root, "templates/starter/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(root, "vendor/Pulumi.yaml", "name: vendored\n");
    writeRepoFile(root, "vendor/Pulumi.dev.yaml", "config: {}\n");

    expect(() => discoverStacks(root)).toThrow("missing a valid top-level name");
    for (const ignore of [
      "**/fixtures/\ntemplates/**\nvendor",
      "**/fixtures\n./templates/\nvendor/",
      "**\n!packages\n!packages/app",
    ]) {
      expect(discoverStacks(root, { ignore })).toEqual([
        { project: "app", stack: "dev", dir: "packages/app" },
      ]);
    }
  });

  it("sorts stacks by project and then stack", () => {
    const root = makeTempDir();
    writeRepoFile(root, "z/Pulumi.yaml", "name: zeta\n");
    writeRepoFile(root, "z/Pulumi.prod.yaml", "config: {}\n");
    writeRepoFile(root, "a/Pulumi.yaml", "name: alpha\n");
    writeRepoFile(root, "a/Pulumi.prod.yaml", "config: {}\n");
    writeRepoFile(root, "a/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(root, "m/Pulumi.yaml", "name: middle\n");
    writeRepoFile(root, "m/Pulumi.staging.yaml", "config: {}\n");

    expect(discoverStacks(root)).toEqual([
      { project: "alpha", stack: "dev", dir: "a" },
      { project: "alpha", stack: "prod", dir: "a" },
      { project: "middle", stack: "staging", dir: "m" },
      { project: "zeta", stack: "prod", dir: "z" },
    ]);
  });

  it("sorts identical project and stack names by directory", () => {
    const root = makeTempDir();
    writeRepoFile(root, "b/Pulumi.yaml", "name: shared\n");
    writeRepoFile(root, "b/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(root, "a/Pulumi.yaml", "name: shared\n");
    writeRepoFile(root, "a/Pulumi.dev.yaml", "config: {}\n");

    expect(discoverStacks(root)).toEqual([
      { project: "shared", stack: "dev", dir: "a" },
      { project: "shared", stack: "dev", dir: "b" },
    ]);
  });

  it("returns no stacks when a project has no stack files", () => {
    const root = makeTempDir();
    writeRepoFile(root, "Pulumi.yaml", "name: app-infra\n");

    expect(discoverStacks(root)).toEqual([]);
  });

  it("throws when a project file has no valid name", () => {
    const root = makeTempDir();
    writeRepoFile(root, "packages/app/Pulumi.yaml", "runtime:\n  name: nodejs\n");
    writeRepoFile(root, "packages/app/Pulumi.dev.yaml", "config: {}\n");

    expect(() => discoverStacks(root)).toThrow(
      'Pulumi project file "packages/app/Pulumi.yaml" is missing a valid top-level name',
    );
  });

  it("throws when both project files exist and Pulumi.yaml has an empty name", () => {
    const root = makeTempDir();
    writeRepoFile(root, "Pulumi.yaml", "name: ''\n");
    writeRepoFile(root, "Pulumi.yml", "name: from-yml\n");
    writeRepoFile(root, "Pulumi.dev.yaml", "config: {}\n");

    expect(() => discoverStacks(root)).toThrow(
      'Pulumi project file "Pulumi.yaml" is missing a valid top-level name',
    );
  });

  it("discovers stacks from stackConfigDir inside or outside the project directory", () => {
    const root = makeTempDir();
    writeRepoFile(
      root,
      "packages/app/Pulumi.yaml",
      "name: app-infra\nruntime: nodejs\nstackConfigDir: stacks\n",
    );
    writeRepoFile(root, "packages/app/stacks/Pulumi.dev.yaml", "config: {}\n");
    writeRepoFile(root, "packages/app/stacks/Pulumi.prod.yaml", "config: {}\n");
    writeRepoFile(root, "packages/app/Pulumi.ignored.yaml", "config: {}\n");

    writeRepoFile(
      root,
      "packages/ext/Pulumi.yaml",
      "name: ext-infra\nruntime: nodejs\nstackConfigDir: ../ext-configs\n",
    );
    writeRepoFile(root, "packages/ext-configs/Pulumi.staging.yaml", "config: {}\n");

    expect(discoverStacks(root)).toEqual([
      {
        project: "app-infra",
        stack: "dev",
        dir: "packages/app",
        stackConfigDir: "packages/app/stacks",
      },
      {
        project: "app-infra",
        stack: "prod",
        dir: "packages/app",
        stackConfigDir: "packages/app/stacks",
      },
      {
        project: "ext-infra",
        stack: "staging",
        dir: "packages/ext",
        stackConfigDir: "packages/ext-configs",
      },
    ]);
  });

  it("ignores missing stackConfigDir or paths escaping outside the repository root", () => {
    const root = makeTempDir();
    const outside = makeTempDir();
    writeRepoFile(outside, "Pulumi.dev.yaml", "config: {}\n");

    writeRepoFile(
      root,
      "packages/missing/Pulumi.yaml",
      "name: missing-cfg\nstackConfigDir: nonexistent\n",
    );
    writeRepoFile(
      root,
      "packages/escape/Pulumi.yaml",
      `name: escape-cfg\nstackConfigDir: ../../../../${outside.slice(1)}\n`,
    );

    const warnings: string[] = [];
    expect(discoverStacks(root, { onWarning: (message) => warnings.push(message) })).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings.join("\n")).toContain(
      'Pulumi project "missing-cfg" (packages/missing/Pulumi.yaml) sets stackConfigDir "nonexistent", which cannot be read',
    );
    expect(warnings.join("\n")).toContain(
      'Pulumi project "escape-cfg" (packages/escape/Pulumi.yaml) sets stackConfigDir',
    );
    expect(warnings.join("\n")).toContain("outside the repository");
    expect(discoverStacks(root)).toEqual([]);
  });

  it("accepts a stackConfigDir whose name merely starts with two dots", () => {
    const root = makeTempDir();
    writeRepoFile(root, "Pulumi.yaml", "name: dotted\nstackConfigDir: ..stacks\n");
    writeRepoFile(root, "..stacks/Pulumi.dev.yaml", "config: {}\n");

    expect(discoverStacks(root)).toEqual([
      { project: "dotted", stack: "dev", dir: ".", stackConfigDir: "..stacks" },
    ]);
  });
});
