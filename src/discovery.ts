import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { normalizeStacks } from "./types.js";
import type { PulumiStack } from "./types.js";

const PULUMI_YAML = "Pulumi.yaml";
const PULUMI_YML = "Pulumi.yml";
const STACK_FILE_PATTERN = /^Pulumi\.(.+)\.ya?ml$/;
const DEFAULT_IGNORE_DIRS: readonly string[] = [".git", "node_modules"];

export interface DiscoverOptions {
  /** Directory names to skip during recursive traversal. Defaults to [".git", "node_modules"]. */
  readonly ignoreDirs?: readonly string[];
}

/** Extracts top-level `name:` scalar from Pulumi.yaml / Pulumi.yml without a YAML library.
 * Must handle:
 * - unquoted values (`name: app-infra`)
 * - trailing comments (`name: app-infra # comment`, only when `#` is preceded by whitespace)
 * - single-quoted values (`name: 'app-infra'`, including `''` escaped single quotes and trailing comments)
 * - double-quoted values (`name: "app-infra"`, including basic escapes and trailing comments)
 * - ignoring indented `name:` keys (nested blocks) and comment lines (`# ...`)
 * Returns undefined if not found or empty.
 */
export function parseProjectName(yamlContent: string): string | undefined {
  const content = stripBom(yamlContent);

  for (const line of content.split(/\r?\n/)) {
    if (
      line.length === 0 ||
      line.startsWith(" ") ||
      line.startsWith("\t") ||
      line.startsWith("#")
    ) {
      continue;
    }

    const match = /^name:(.*)$/.exec(line);
    if (match === null) {
      continue;
    }

    return parseYamlScalar((match[1] ?? "").trimStart());
  }

  return undefined;
}

/** Recursively scans `rootDir` for `Pulumi.yaml` (or `Pulumi.yml`, preferring `Pulumi.yaml` if both exist in the same dir),
 * parses `name` (throw an informative Error if a Pulumi project file has no valid `name`),
 * discovers sibling `Pulumi.<stack>.yaml` / `Pulumi.<stack>.yml` files (matching `/^Pulumi\.(.+)\.ya?ml$/`),
 * converts `dir` to repo-relative POSIX path ("." for root), skips `ignoreDirs` (and does not follow symlinks),
 * and returns `normalizeStacks(results)`.
 */
export function discoverStacks(rootDir: string, options?: DiscoverOptions): PulumiStack[] {
  const ignoreDirs = new Set(options?.ignoreDirs ?? DEFAULT_IGNORE_DIRS);
  const root = resolve(rootDir);
  const stacks: PulumiStack[] = [];

  const visit = (dir: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true });
    let projectFileName: string | undefined;
    const stackNames = new Set<string>();

    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }

      if (entry.isDirectory()) {
        if (!ignoreDirs.has(entry.name)) {
          visit(join(dir, entry.name));
        }
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      if (entry.name === PULUMI_YAML) {
        projectFileName = PULUMI_YAML;
        continue;
      }

      if (entry.name === PULUMI_YML && projectFileName === undefined) {
        projectFileName = PULUMI_YML;
        continue;
      }

      const stackName = STACK_FILE_PATTERN.exec(entry.name)?.[1];
      if (stackName !== undefined) {
        stackNames.add(stackName);
      }
    }

    if (projectFileName === undefined) {
      return;
    }

    const projectFilePath = join(dir, projectFileName);
    const project = parseProjectName(readFileSync(projectFilePath, "utf8"));
    if (project === undefined) {
      throw new Error(
        `Pulumi project file "${toPosixRelative(root, projectFilePath)}" is missing a valid top-level name`,
      );
    }

    const repoDir = toRepoDir(root, dir);
    for (const stack of stackNames) {
      stacks.push({ project, stack, dir: repoDir });
    }
  };

  visit(root);
  return normalizeStacks(stacks);
}

function toRepoDir(root: string, dir: string): string {
  const repoRelative = relative(root, dir);
  if (repoRelative === "") {
    return ".";
  }
  return toPosix(repoRelative);
}

function toPosixRelative(root: string, filePath: string): string {
  const repoRelative = relative(root, filePath);
  if (repoRelative === "") {
    return filePath;
  }
  return toPosix(repoRelative);
}

function toPosix(filePath: string): string {
  return filePath.split(sep).join("/");
}

function stripBom(content: string): string {
  if (content.charCodeAt(0) === 0xfeff) {
    return content.slice(1);
  }
  return content;
}

function parseYamlScalar(raw: string): string | undefined {
  if (raw.length === 0) {
    return undefined;
  }

  if (raw.startsWith("'")) {
    return parseSingleQuoted(raw);
  }

  if (raw.startsWith('"')) {
    return parseDoubleQuoted(raw);
  }

  return parseUnquoted(raw);
}

function parseUnquoted(raw: string): string | undefined {
  let end = raw.length;

  for (let index = 0; index < raw.length; index += 1) {
    if (raw[index] !== "#") {
      continue;
    }

    const previous = raw[index - 1];
    if (previous === undefined || previous === " " || previous === "\t") {
      end = index;
      break;
    }
  }

  const value = raw.slice(0, end).trim();
  return value.length === 0 ? undefined : value;
}

function parseSingleQuoted(raw: string): string | undefined {
  let value = "";
  let index = 1;
  let closed = false;

  for (; index < raw.length; index += 1) {
    const char = raw[index];
    if (char !== "'") {
      value += char ?? "";
      continue;
    }

    if (raw[index + 1] === "'") {
      value += "'";
      index += 1;
      continue;
    }

    closed = true;
    index += 1;
    break;
  }

  if (!closed || !hasOnlyTrailingComment(raw.slice(index))) {
    return undefined;
  }

  return value.length === 0 ? undefined : value;
}

function parseDoubleQuoted(raw: string): string | undefined {
  let value = "";
  let index = 1;
  let closed = false;

  for (; index < raw.length; index += 1) {
    const char = raw[index];
    if (char === "\\") {
      const escaped = raw[index + 1];
      if (escaped === undefined) {
        return undefined;
      }
      value += decodeEscape(escaped);
      index += 1;
      continue;
    }

    if (char === '"') {
      closed = true;
      index += 1;
      break;
    }

    value += char ?? "";
  }

  if (!closed || !hasOnlyTrailingComment(raw.slice(index))) {
    return undefined;
  }

  return value.length === 0 ? undefined : value;
}

function decodeEscape(char: string): string {
  switch (char) {
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case "b":
      return "\b";
    case "f":
      return "\f";
    case "0":
      return "\0";
    case "\\":
    case '"':
    case "'":
    case "/":
      return char;
    default:
      return char;
  }
}

function hasOnlyTrailingComment(rest: string): boolean {
  let index = 0;
  while (index < rest.length && (rest[index] === " " || rest[index] === "\t")) {
    index += 1;
  }

  const remainder = rest.slice(index);
  return remainder.length === 0 || remainder.startsWith("#");
}
