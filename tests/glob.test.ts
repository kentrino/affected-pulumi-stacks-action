import { describe, expect, it } from "vite-plus/test";
import { compileGlob, matchGlob, matchesGlobRules, parseGlobRules } from "../src/glob.js";

describe("parseGlobRules", () => {
  it("trims lines, drops blanks, applies negation, and strips a leading ./", () => {
    expect(
      parseGlobRules("  **  \r\n\n  !./bootstrap/* \n\tbootstrap/dev\n!  ./app-infra/dev  \n"),
    ).toEqual([
      { pattern: "**", negated: false },
      { pattern: "bootstrap/*", negated: true },
      { pattern: "bootstrap/dev", negated: false },
      { pattern: "app-infra/dev", negated: true },
    ]);
  });

  it("returns no rules for empty or whitespace-only input", () => {
    expect(parseGlobRules("")).toEqual([]);
    expect(parseGlobRules(" \n\t\r\n  ")).toEqual([]);
  });
});

describe("compileGlob and matchGlob", () => {
  it("matches ** across separators and * within a single segment, including leading dots", () => {
    expect(matchGlob("**", "a/b/c")).toBe(true);
    expect(matchGlob("**", ".env")).toBe(true);
    expect(matchGlob("*", ".env")).toBe(true);
    expect(matchGlob("*", "a/b")).toBe(false);
    expect(matchGlob("src/*", "src/.env")).toBe(true);
    expect(matchGlob("src/*", "src/a/b")).toBe(false);
    expect(matchGlob("*.yaml", ".env.yaml")).toBe(true);
  });

  it("treats ? as a single non-slash character", () => {
    expect(matchGlob("a?c", "abc")).toBe(true);
    expect(matchGlob("a?c", "ac")).toBe(false);
    expect(matchGlob("a?c", "a/c")).toBe(false);
    expect(matchGlob("?", ".")).toBe(true);
    expect(matchGlob(".en?", ".env")).toBe(true);
  });

  it("matches **/ as zero or more directory segments", () => {
    expect(matchGlob("**/a.ts", "a.ts")).toBe(true);
    expect(matchGlob("**/a.ts", "x/y/a.ts")).toBe(true);
    expect(matchGlob("**/a.ts", "x/y/a.ts.bak")).toBe(false);
    expect(matchGlob("**/a.ts", "x/ya.ts")).toBe(false);
    expect(matchGlob("a/**/b", "a/b")).toBe(true);
    expect(matchGlob("a/**/b", "a/x/b")).toBe(true);
    expect(matchGlob("a/**/b", "a/x/y/b")).toBe(true);
    expect(matchGlob("a/**/b", "a/b/c")).toBe(false);
    expect(matchGlob("a/**/b", "ab")).toBe(false);
  });

  it("matches everything under a directory for ** and a trailing slash", () => {
    expect(matchGlob("dir/**", "dir/file")).toBe(true);
    expect(matchGlob("dir/**", "dir/nested/file")).toBe(true);
    expect(matchGlob("dir/**", "dir")).toBe(false);
    expect(matchGlob("dir/**", "directory/file")).toBe(false);
    expect(matchGlob("dir/", "dir/file")).toBe(true);
    expect(matchGlob("dir/", "dir/nested/file")).toBe(true);
    expect(matchGlob("dir/", "dir")).toBe(false);
    expect(matchGlob("src/**", "src/a.ts")).toBe(true);
    expect(matchGlob("src/**", "src/nested/a.ts")).toBe(true);
    expect(matchGlob("src/**/*.ts", "src/a.ts")).toBe(true);
    expect(matchGlob("src/**/*.ts", "src/nested/a.ts")).toBe(true);
    expect(matchGlob("src/**/*.ts", "src/a.tsx")).toBe(false);
    expect(matchGlob("**/.env", ".env")).toBe(true);
    expect(matchGlob("**/.env", "packages/app/.env")).toBe(true);
    expect(matchGlob("**/.env", "packages/app/.env.local")).toBe(false);
  });

  it("escapes regex metacharacters", () => {
    expect(matchGlob("file.txt", "file.txt")).toBe(true);
    expect(matchGlob("file.txt", "fileXtxt")).toBe(false);
    expect(matchGlob("app.infra/*", "app.infra/dev")).toBe(true);
    expect(matchGlob("app.infra/*", "appXinfra/dev")).toBe(false);
    expect(matchGlob("a+b", "a+b")).toBe(true);
    expect(matchGlob("a+b", "aaab")).toBe(false);
    expect(matchGlob("a|b", "a|b")).toBe(true);
    expect(matchGlob("a|b", "a")).toBe(false);
    expect(matchGlob("pnpm-lock.yaml", "pnpm-lock.yaml")).toBe(true);
    expect(matchGlob("pnpm-lock.yaml", "pnpm-lockXyaml")).toBe(false);
    expect(compileGlob("file.txt").source).toBe("^file\\.txt$");
  });
});

describe("matchesGlobRules", () => {
  it("returns false when there are no rules", () => {
    expect(matchesGlobRules("app-infra/dev", [])).toBe(false);
  });

  it("includes everything except negated matches when every rule is negated", () => {
    const rules = parseGlobRules("!bootstrap/*");

    expect(matchesGlobRules("bootstrap/dev", rules)).toBe(false);
    expect(matchesGlobRules("app-infra/dev", rules)).toBe(true);
  });

  it("applies inclusion, project exclusion, stack exclusion, and ordered re-inclusion", () => {
    const rules = parseGlobRules("**\n!bootstrap/*\n!app-infra/dev\nbootstrap/dev\n");

    expect(matchesGlobRules("bootstrap/dev", rules)).toBe(true);
    expect(matchesGlobRules("bootstrap/prod", rules)).toBe(false);
    expect(matchesGlobRules("app-infra/dev", rules)).toBe(false);
    expect(matchesGlobRules("app-infra/prod", rules)).toBe(true);
    expect(matchesGlobRules("base/prod", rules)).toBe(true);
  });

  it("lets a later exclusion override an earlier inclusion", () => {
    const rules = parseGlobRules("bootstrap/dev\n!bootstrap/*");

    expect(matchesGlobRules("bootstrap/dev", rules)).toBe(false);
    expect(matchesGlobRules("app-infra/dev", rules)).toBe(false);
  });
});
