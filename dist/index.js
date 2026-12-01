import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
//#region src/glob.ts
const REGEX_METACHARACTERS = /* @__PURE__ */ new Set([
	"\\",
	"^",
	"$",
	".",
	"+",
	"(",
	")",
	"|",
	"{",
	"}",
	"[",
	"]"
]);
/** Splits on /\r?\n/, trims each line, drops blank lines, handles leading "!" negation (strip leading "./" on pattern if present). */
function parseGlobRules(input) {
	const rules = [];
	for (const line of input.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		const negated = trimmed.startsWith("!");
		let pattern = negated ? trimmed.slice(1).trim() : trimmed;
		if (pattern.startsWith("./")) pattern = pattern.slice(2);
		rules.push({
			pattern,
			negated
		});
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
function compileGlob(pattern) {
	const normalized = pattern.endsWith("/") ? `${pattern}**` : pattern;
	let source = "";
	for (let index = 0; index < normalized.length; index += 1) {
		const char = normalized[index];
		if (char === void 0) break;
		if (char === "*") {
			if (normalized[index + 1] === "*") {
				if (normalized[index + 2] === "/") {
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
const compiledGlobs = /* @__PURE__ */ new Map();
/** Tests `target` against `pattern`, compiling each distinct pattern only once. */
function matchGlob(pattern, target) {
	let regex = compiledGlobs.get(pattern);
	if (regex === void 0) {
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
function matchesGlobRules(target, rules) {
	if (rules.length === 0) return false;
	let included = rules.every((rule) => rule.negated);
	for (const rule of rules) if (matchGlob(rule.pattern, target)) included = !rule.negated;
	return included;
}
function escapeLiteral(char) {
	if (REGEX_METACHARACTERS.has(char)) return `\\${char}`;
	return char;
}
//#endregion
//#region src/paths.ts
/** Matches `Pulumi.<stack>.yaml` / `Pulumi.<stack>.yml` (a file name, not a path) and captures the stack name. */
const STACK_CONFIG_FILE = /^Pulumi\.([^/]+)\.ya?ml$/;
/** Removes every leading `./` from a repo-relative POSIX path. */
function stripLeadingDotSlash(filePath) {
	let normalized = filePath;
	while (normalized.startsWith("./")) normalized = normalized.slice(2);
	return normalized;
}
//#endregion
//#region src/types.ts
/** Deterministic code-unit comparator: project -> stack -> dir. */
function compareStacks(a, b) {
	return compareCodeUnits(a.project, b.project) || compareCodeUnits(a.stack, b.stack) || compareCodeUnits(a.dir, b.dir);
}
/** Deduplicates stacks (by project, stack, dir) and sorts deterministically via compareStacks. */
function normalizeStacks(stacks) {
	const unique = [];
	const seen = /* @__PURE__ */ new Set();
	for (const stack of stacks) {
		const key = `${stack.project}\0${stack.stack}\0${stack.dir}`;
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(stack);
	}
	return unique.sort(compareStacks);
}
function compareCodeUnits(left, right) {
	if (left < right) return -1;
	if (left > right) return 1;
	return 0;
}
//#endregion
//#region src/affected.ts
/**
* Extracts repo-relative workflow path from `GITHUB_WORKFLOW_REF`.
* Example: "owner/repo/.github/workflows/ci.yml@refs/heads/main" -> ".github/workflows/ci.yml".
* Returns undefined if missing or malformed.
*/
function parseWorkflowPath(workflowRef) {
	const trimmed = workflowRef?.trim() ?? "";
	if (trimmed.length === 0) return;
	const atIndex = trimmed.indexOf("@");
	if (atIndex <= 0) return;
	const segments = stripLeadingDotSlash(trimmed.slice(0, atIndex)).split("/");
	if (segments.length < 3) return;
	const remainder = stripLeadingDotSlash(segments.slice(2).join("/"));
	if (remainder.length === 0) return;
	return remainder;
}
/** Evaluates which eligible candidate stacks are affected by the diff. */
function evaluateAffectedStacks(input) {
	const candidates = normalizeStacks(input.stacks);
	if (input.diff.mode === "fallback") return candidates;
	if (input.diff.changedFiles.length === 0) return [];
	const globalRules = input.globalDependencies ? parseGlobRules(input.globalDependencies) : [];
	const workflowPath = parseWorkflowPath(input.workflowRef);
	const changedFiles = input.diff.changedFiles.map((file) => stripLeadingDotSlash(file));
	for (const changedFile of changedFiles) {
		const matchesWorkflow = workflowPath !== void 0 && changedFile === workflowPath;
		const matchesGlobal = globalRules.length > 0 && matchesGlobRules(changedFile, globalRules);
		if (matchesWorkflow || matchesGlobal) return candidates;
	}
	const grouped = groupByProject(candidates);
	const affected = [];
	for (const changedFile of changedFiles) for (const group of grouped.values()) {
		const configRelPath = relativeToProject(group.configDir, changedFile);
		if (configRelPath !== void 0) {
			const changedStack = STACK_CONFIG_FILE.exec(configRelPath)?.[1];
			if (changedStack !== void 0) {
				for (const stack of group.stacks) if (stack.stack === changedStack) affected.push(stack);
				continue;
			}
		}
		if (relativeToProject(group.dir, changedFile) !== void 0) for (const stack of group.stacks) affected.push(stack);
	}
	return normalizeStacks(affected);
}
function groupByProject(stacks) {
	const grouped = /* @__PURE__ */ new Map();
	for (const stack of stacks) {
		const configDir = stack.stackConfigDir ?? stack.dir;
		const key = `${stack.dir}\0${configDir}`;
		const existing = grouped.get(key);
		if (existing === void 0) {
			grouped.set(key, {
				dir: stack.dir,
				configDir,
				stacks: [stack]
			});
			continue;
		}
		existing.stacks.push(stack);
	}
	return grouped;
}
function relativeToProject(dir, changedFile) {
	if (dir === ".") return changedFile;
	const prefix = `${dir}/`;
	if (!changedFile.startsWith(prefix)) return;
	return changedFile.slice(prefix.length);
}
//#endregion
//#region src/diff.ts
/** Node's 1 MiB default overflows on diffs touching tens of thousands of files. */
const GIT_MAX_BUFFER = 268435456;
const ALL_ZERO_SHA = /^[0]+$/;
const SUPPORTED_EVENTS = /* @__PURE__ */ new Set([
	"merge_group",
	"pull_request",
	"push"
]);
/** Resolves the Git diff base ref/SHA from explicit `base` input or GitHub Actions event JSON. */
function resolveDiffBase(context) {
	const explicitBase = context.base?.trim();
	if (explicitBase !== void 0 && explicitBase.length > 0) return normalizeCommitRef(explicitBase, "explicit base");
	const eventName = context.eventName;
	if (eventName === void 0 || eventName.length === 0) return { reason: "GitHub event name is missing" };
	if (!SUPPORTED_EVENTS.has(eventName)) return { reason: `event "${eventName}" does not provide a diff base` };
	const eventPath = context.eventPath;
	if (eventPath === void 0 || eventPath.length === 0) return { reason: "GitHub event path is missing" };
	const payload = readEventPayload(eventPath);
	if ("reason" in payload) return payload;
	if (eventName === "push") return resolvePushBase(payload.value);
	if (eventName === "merge_group") return resolveMergeGroupBase(payload.value);
	return resolvePullRequestBase(payload.value);
}
/** Computes changed repo-relative POSIX file paths between resolved base and HEAD, or enters fallback mode. */
function resolveDiff(context) {
	const resolvedBase = resolveDiffBase(context);
	if ("reason" in resolvedBase) return {
		mode: "fallback",
		reason: resolvedBase.reason
	};
	let resolvedSha;
	try {
		resolvedSha = execGit(context.cwd, [
			"rev-parse",
			"--verify",
			"--quiet",
			`${resolvedBase.base}^{commit}`
		]).trim();
	} catch (error) {
		return {
			mode: "fallback",
			reason: `base commit "${resolvedBase.base}" is not reachable: ${errorMessage(error)}`
		};
	}
	if (resolvedSha.length === 0) return {
		mode: "fallback",
		reason: `base commit "${resolvedBase.base}" is not reachable`
	};
	let prefix;
	try {
		prefix = execGit(context.cwd, ["rev-parse", "--show-prefix"]).trim();
	} catch (error) {
		return {
			mode: "fallback",
			reason: `unable to locate the repository root: ${errorMessage(error)}`
		};
	}
	if (prefix.length > 0) return {
		mode: "fallback",
		reason: `working directory is "${prefix}" inside the repository, not the repository root`
	};
	const explicitBase = context.base?.trim();
	const diffRevisions = (explicitBase === void 0 || explicitBase.length === 0) && context.eventName === "push" ? [resolvedSha, "HEAD"] : [`${resolvedSha}...HEAD`];
	let diffOutput;
	try {
		diffOutput = execGit(context.cwd, [
			"diff",
			"--name-only",
			"--no-renames",
			"-z",
			...diffRevisions
		]);
	} catch (error) {
		return {
			mode: "fallback",
			reason: `git diff against "${resolvedSha}" failed: ${errorMessage(error)}`
		};
	}
	return {
		mode: "diff",
		base: resolvedSha,
		changedFiles: parseDiffPaths(diffOutput)
	};
}
function resolvePushBase(payload) {
	if (!isRecord(payload)) return { reason: "push event payload is not an object" };
	return normalizeCommitRef(payload.before, "push before SHA");
}
function resolvePullRequestBase(payload) {
	if (!isRecord(payload)) return { reason: "pull request event payload is not an object" };
	const pullRequest = payload.pull_request;
	const base = isRecord(pullRequest) ? pullRequest.base : void 0;
	return normalizeCommitRef(isRecord(base) ? base.sha : void 0, "pull request base SHA");
}
function resolveMergeGroupBase(payload) {
	if (!isRecord(payload)) return { reason: "merge group event payload is not an object" };
	const mergeGroup = payload.merge_group;
	return normalizeCommitRef(isRecord(mergeGroup) ? mergeGroup.base_sha : void 0, "merge group base SHA");
}
function normalizeCommitRef(value, label) {
	if (typeof value !== "string") return { reason: `${label} is missing` };
	const trimmed = value.trim();
	if (trimmed.length === 0) return { reason: `${label} is missing` };
	if (ALL_ZERO_SHA.test(trimmed)) return { reason: `${label} is an all-zero SHA` };
	return { base: trimmed };
}
function readEventPayload(eventPath) {
	let content;
	try {
		content = readFileSync(eventPath, "utf8");
	} catch (error) {
		return { reason: `unable to read GitHub event payload at "${eventPath}": ${errorMessage(error)}` };
	}
	try {
		return { value: JSON.parse(content) };
	} catch {
		return { reason: `GitHub event payload is not valid JSON: ${eventPath}` };
	}
}
function execGit(cwd, args) {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		],
		maxBuffer: GIT_MAX_BUFFER
	});
}
/** Splits `git diff -z` output. Git already prints repo-relative paths with `/` separators on every platform. */
function parseDiffPaths(output) {
	return output.split("\0").filter((entry) => entry.length > 0);
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function errorMessage(error) {
	if (error instanceof Error) return error.message;
	return "unknown error";
}
//#endregion
//#region src/discovery.ts
const PULUMI_YAML = "Pulumi.yaml";
const PULUMI_YML = "Pulumi.yml";
const DEFAULT_IGNORE_DIRS = [".git", "node_modules"];
/** Extracts a top-level YAML scalar without a YAML library.
* Handles unquoted, single-quoted, and double-quoted values, trailing comments,
* and ignores indented keys plus comment lines. Returns undefined if missing or empty.
*/
function parseTopLevelScalar(yamlContent, key) {
	const content = stripBom(yamlContent);
	const pattern = new RegExp(`^${key}:(.*)$`);
	for (const line of content.split(/\r?\n/)) {
		if (line.length === 0 || line.startsWith(" ") || line.startsWith("	") || line.startsWith("#")) continue;
		const match = pattern.exec(line);
		if (match === null) continue;
		return parseYamlScalar((match[1] ?? "").trimStart());
	}
}
/** Extracts the top-level `name:` scalar from Pulumi.yaml / Pulumi.yml. */
function parseProjectName(yamlContent) {
	return parseTopLevelScalar(yamlContent, "name");
}
/** Extracts the top-level `stackConfigDir:` scalar from Pulumi.yaml / Pulumi.yml. */
function parseStackConfigDir(yamlContent) {
	return parseTopLevelScalar(yamlContent, "stackConfigDir");
}
/** Recursively scans `rootDir` for `Pulumi.yaml` (or `Pulumi.yml`, preferring `Pulumi.yaml` if both exist in the same dir),
* parses `name` (throw an informative Error if a Pulumi project file has no valid `name`),
* discovers `Pulumi.<stack>.yaml` / `Pulumi.<stack>.yml` files (matching `/^Pulumi\.(.+)\.ya?ml$/`)
* next to the project or in `stackConfigDir` when that key is set,
* converts `dir` to repo-relative POSIX path ("." for root), skips `ignoreDirs` (and does not follow symlinks),
* and returns `normalizeStacks(results)`.
*/
function discoverStacks(rootDir, options) {
	const ignoreDirs = new Set(options?.ignoreDirs ?? DEFAULT_IGNORE_DIRS);
	const ignoreRules = parseGlobRules(options?.ignore ?? "");
	const root = resolve(rootDir);
	const isIgnored = (dir) => {
		const repoDir = toRepoDir(root, dir);
		let ignored = false;
		for (const rule of ignoreRules) if (matchGlob(rule.pattern, repoDir) || matchGlob(rule.pattern, `${repoDir}/`)) ignored = !rule.negated;
		return ignored;
	};
	const stacks = [];
	const visit = (dir) => {
		const entries = readdirSync(dir, { withFileTypes: true });
		let projectFileName;
		const stackNames = /* @__PURE__ */ new Set();
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			if (entry.isDirectory()) {
				const child = join(dir, entry.name);
				if (!ignoreDirs.has(entry.name) && !isIgnored(child)) visit(child);
				continue;
			}
			if (!entry.isFile()) continue;
			if (entry.name === PULUMI_YAML) {
				projectFileName = PULUMI_YAML;
				continue;
			}
			if (entry.name === PULUMI_YML && projectFileName === void 0) {
				projectFileName = PULUMI_YML;
				continue;
			}
			const stackName = STACK_CONFIG_FILE.exec(entry.name)?.[1];
			if (stackName !== void 0) stackNames.add(stackName);
		}
		if (projectFileName === void 0) return;
		const projectFilePath = join(dir, projectFileName);
		const projectContent = readFileSync(projectFilePath, "utf8");
		const project = parseProjectName(projectContent);
		if (project === void 0) throw new Error(`Pulumi project file "${toPosixRelative(root, projectFilePath)}" is missing a valid top-level name`);
		const repoDir = toRepoDir(root, dir);
		const rawStackConfigDir = parseStackConfigDir(projectContent);
		if (rawStackConfigDir === void 0) {
			for (const stack of stackNames) stacks.push({
				project,
				stack,
				dir: repoDir
			});
			return;
		}
		const configDir = resolve(dir, rawStackConfigDir);
		const relToRoot = relative(root, configDir);
		if (relToRoot === ".." || relToRoot.startsWith(`..${sep}`) || isAbsolute(relToRoot)) {
			options?.onWarning?.(`Pulumi project "${project}" (${toPosixRelative(root, projectFilePath)}) sets stackConfigDir "${rawStackConfigDir}" outside the repository; no stacks were discovered for it`);
			return;
		}
		let configEntries;
		try {
			configEntries = readdirSync(configDir, { withFileTypes: true });
		} catch {
			options?.onWarning?.(`Pulumi project "${project}" (${toPosixRelative(root, projectFilePath)}) sets stackConfigDir "${rawStackConfigDir}", which cannot be read; no stacks were discovered for it`);
			return;
		}
		const configStackNames = /* @__PURE__ */ new Set();
		for (const entry of configEntries) {
			if (entry.isSymbolicLink() || !entry.isFile()) continue;
			const stackName = STACK_CONFIG_FILE.exec(entry.name)?.[1];
			if (stackName !== void 0) configStackNames.add(stackName);
		}
		const repoConfigDir = toRepoDir(root, configDir);
		for (const stack of configStackNames) {
			if (repoConfigDir === repoDir) {
				stacks.push({
					project,
					stack,
					dir: repoDir
				});
				continue;
			}
			stacks.push({
				project,
				stack,
				dir: repoDir,
				stackConfigDir: repoConfigDir
			});
		}
	};
	visit(root);
	return normalizeStacks(stacks);
}
function toRepoDir(root, dir) {
	const repoRelative = relative(root, dir);
	if (repoRelative === "") return ".";
	return toPosix(repoRelative);
}
function toPosixRelative(root, filePath) {
	const repoRelative = relative(root, filePath);
	if (repoRelative === "") return filePath;
	return toPosix(repoRelative);
}
function toPosix(filePath) {
	return filePath.split(sep).join("/");
}
function stripBom(content) {
	if (content.charCodeAt(0) === 65279) return content.slice(1);
	return content;
}
function parseYamlScalar(raw) {
	if (raw.length === 0) return;
	if (raw.startsWith("'")) return parseSingleQuoted(raw);
	if (raw.startsWith("\"")) return parseDoubleQuoted(raw);
	return parseUnquoted(raw);
}
function parseUnquoted(raw) {
	let end = raw.length;
	for (let index = 0; index < raw.length; index += 1) {
		if (raw[index] !== "#") continue;
		const previous = raw[index - 1];
		if (previous === void 0 || previous === " " || previous === "	") {
			end = index;
			break;
		}
	}
	const value = raw.slice(0, end).trim();
	return value.length === 0 ? void 0 : value;
}
function parseSingleQuoted(raw) {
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
	if (!closed || !hasOnlyTrailingComment(raw.slice(index))) return;
	return value.length === 0 ? void 0 : value;
}
function parseDoubleQuoted(raw) {
	let value = "";
	let index = 1;
	let closed = false;
	for (; index < raw.length; index += 1) {
		const char = raw[index];
		if (char === "\\") {
			const escaped = raw[index + 1];
			if (escaped === void 0) return;
			value += decodeEscape(escaped);
			index += 1;
			continue;
		}
		if (char === "\"") {
			closed = true;
			index += 1;
			break;
		}
		value += char ?? "";
	}
	if (!closed || !hasOnlyTrailingComment(raw.slice(index))) return;
	return value.length === 0 ? void 0 : value;
}
function decodeEscape(char) {
	switch (char) {
		case "n": return "\n";
		case "r": return "\r";
		case "t": return "	";
		case "b": return "\b";
		case "f": return "\f";
		case "0": return "\0";
		case "\\":
		case "\"":
		case "'":
		case "/": return char;
		default: return char;
	}
}
function hasOnlyTrailingComment(rest) {
	let index = 0;
	while (index < rest.length && (rest[index] === " " || rest[index] === "	")) index += 1;
	const remainder = rest.slice(index);
	return remainder.length === 0 || remainder.startsWith("#");
}
//#endregion
//#region src/filter.ts
const DEFAULT_STACKS_FILTER = "**";
/** Filters stacks by evaluating `patternsInput` (defaults to "**" when undefined or whitespace-only)
* against `${stack.project}/${stack.stack}`, returning normalized (deduplicated & sorted) stacks.
*/
function filterStacks(stacks, patternsInput) {
	const rules = parseGlobRules(patternsInput === void 0 || patternsInput.trim().length === 0 ? DEFAULT_STACKS_FILTER : patternsInput);
	const selected = [];
	for (const stack of stacks) if (matchesGlobRules(`${stack.project}/${stack.stack}`, rules)) selected.push(stack);
	return normalizeStacks(selected);
}
//#endregion
//#region src/index.ts
/**
* Discovers Pulumi stacks, filters them, resolves the Git diff, and writes
* `stacks` and `count` for the current GitHub Actions step.
*/
function run() {
	const env = process.env;
	const workspace = env.GITHUB_WORKSPACE;
	const workspaceRoot = workspace !== void 0 && workspace.length > 0 ? workspace : process.cwd();
	const root = resolve(workspaceRoot, env["INPUT_WORKING-DIRECTORY"]?.trim() ?? "");
	const filtered = filterStacks(discoverStacks(root, {
		ignore: env.INPUT_IGNORE,
		onWarning: logWarning
	}), env.INPUT_STACKS);
	const diff = resolveDiff({
		cwd: root,
		base: env.INPUT_BASE,
		eventName: env.GITHUB_EVENT_NAME,
		eventPath: env.GITHUB_EVENT_PATH
	});
	const affected = evaluateAffectedStacks({
		stacks: filtered,
		diff,
		globalDependencies: env["INPUT_GLOBAL-DEPENDENCIES"],
		workflowRef: env.GITHUB_WORKFLOW_REF
	});
	logResolution(diff, affected.length);
	const stacks = JSON.stringify(affected.map((stack) => ({
		project: stack.project,
		stack: stack.stack,
		dir: stack.dir
	})));
	const count = String(affected.length);
	writeActionOutputs(env.GITHUB_OUTPUT, stacks, count);
	return {
		stacks,
		count
	};
}
function logResolution(diff, affectedCount) {
	if (diff.mode === "fallback") {
		const reason = escapeWorkflowCommandData(diff.reason);
		process.stdout.write(`::notice::Fallback mode (returning all ${affectedCount} filtered stacks): ${reason}\n`);
		return;
	}
	process.stdout.write(`Diff mode: base=${diff.base}, changed files=${diff.changedFiles.length}, affected stacks=${affectedCount}\n`);
}
function logWarning(message) {
	process.stdout.write(`::warning::${escapeWorkflowCommandData(message)}\n`);
}
function escapeWorkflowCommandData(value) {
	return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}
function writeActionOutputs(outputFile, stacks, count) {
	writeOutput(outputFile, "stacks", stacks);
	writeOutput(outputFile, "count", count);
}
function writeOutput(outputFile, name, value) {
	if (outputFile === void 0 || outputFile.length === 0) {
		process.stdout.write(`${name}=${value}\n`);
		return;
	}
	const delimiter = `ghadelimiter_${randomBytes(16).toString("hex")}`;
	appendFileSync(outputFile, `${name}<<${delimiter}\n${value}\n${delimiter}\n`, "utf8");
}
function main() {
	try {
		run();
	} catch (error) {
		process.stdout.write(`::error::${escapeWorkflowCommandData(formatError(error))}\n`);
		process.exitCode = 1;
	}
}
function formatError(error) {
	if (error instanceof Error && error.message.length > 0) return `affected-pulumi-stacks-action: ${error.message}`;
	return "affected-pulumi-stacks-action: failed to determine affected stacks";
}
function isDirectRun() {
	const entrypoint = process.argv[1];
	if (entrypoint === void 0 || entrypoint.length === 0) return false;
	try {
		return pathToFileURL(realpathSync(entrypoint)).href === pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href;
	} catch {
		return false;
	}
}
if (isDirectRun()) main();
//#endregion
export { run };
