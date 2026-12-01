import type { GlobRule } from "./types.js";

const REGEX_METACHARACTERS = new Set(["\\", "^", "$", ".", "+", "(", ")", "|", "{", "}", "[", "]"]);

/** Splits on /\r?\n/, trims each line, drops blank lines, handles leading "!" negation (strip leading "./" on pattern if present). */
export function parseGlobRules(input: string): GlobRule[] {
  const rules: GlobRule[] = [];

  for (const line of input.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const negated = trimmed.startsWith("!");
    let pattern = negated ? trimmed.slice(1).trim() : trimmed;
    if (pattern.startsWith("./")) {
      pattern = pattern.slice(2);
    }

    rules.push({ pattern, negated });
  }

  return rules;
}

/**
 * Compiles a POSIX glob pattern into a RegExp.
 *
 * `**` matches zero or more characters, including `/`. A globstar followed by `/`
 * matches zero or more directory segments, so it matches both `a.ts` and `x/y/a.ts`,
 * `a` + globstar + `b` matches `a/b` and `a/x/b`, and `dir` + globstar matches everything
 * under `dir/`. `*` matches zero or more non-`/` characters, including leading dots such
 * as `.env`. `?` matches a single non-`/` character. A trailing `/` matches everything
 * under that directory (`dir/` is treated as `dir` + globstar). Regex metacharacters are escaped.
 */
export function compileGlob(pattern: string): RegExp {
  const normalized = pattern.endsWith("/") ? `${pattern}**` : pattern;
  let source = "";

  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    if (char === undefined) {
      break;
    }

    if (char === "*") {
      if (normalized[index + 1] === "*") {
        if (normalized[index + 2] === "/") {
          // `**/` matches zero or more directory segments, including none (`a/**/b` -> `a/b`).
          source += "(?:[^/]+/)*";
          index += 2;
          continue;
        }

        source += ".*";
        index += 1;
        continue;
      }

      source += "[^/]*";
      continue;
    }

    if (char === "?") {
      source += "[^/]";
      continue;
    }

    source += escapeLiteral(char);
  }

  return new RegExp(`^${source}$`);
}

const compiledGlobs = new Map<string, RegExp>();

/** Tests `target` against `pattern`, compiling each distinct pattern only once. */
export function matchGlob(pattern: string, target: string): boolean {
  let regex = compiledGlobs.get(pattern);
  if (regex === undefined) {
    regex = compileGlob(pattern);
    compiledGlobs.set(pattern, regex);
  }
  return regex.test(target);
}

/** Evaluates rules in order against `target`:
 * - Empty rules -> false.
 * - If all rules are negated (no positive rules), start with `included = true`; otherwise start with `included = false`.
 * - For each rule: if `matchGlob(rule.pattern, target)` is true, set `included = !rule.negated`.
 * - This supports ordered re-inclusion/exclusion like `**`, `!bootstrap/*`, `bootstrap/dev`.
 */
export function matchesGlobRules(target: string, rules: readonly GlobRule[]): boolean {
  if (rules.length === 0) {
    return false;
  }

  let included = rules.every((rule) => rule.negated);

  for (const rule of rules) {
    if (matchGlob(rule.pattern, target)) {
      included = !rule.negated;
    }
  }

  return included;
}

function escapeLiteral(char: string): string {
  if (REGEX_METACHARACTERS.has(char)) {
    return `\\${char}`;
  }
  return char;
}
