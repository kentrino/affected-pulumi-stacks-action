import { randomBytes } from "node:crypto";
import { appendFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { evaluateAffectedStacks } from "./affected.js";
import { resolveDiff } from "./diff.js";
import type { DiffResolution } from "./diff.js";
import { discoverStacks } from "./discovery.js";
import { filterStacks } from "./filter.js";

export interface ActionOutputs {
  readonly stacks: string;
  readonly count: string;
}

/**
 * Discovers Pulumi stacks, filters them, resolves the Git diff, and writes
 * `stacks` and `count` for the current GitHub Actions step.
 */
export function run(): ActionOutputs {
  const env = process.env;
  const workspace = env.GITHUB_WORKSPACE;
  const workspaceRoot = workspace !== undefined && workspace.length > 0 ? workspace : process.cwd();
  // `working-directory` points at a repository checked out below the workspace
  // (actions/checkout `path:`); an absolute value is used as is.
  const root = resolve(workspaceRoot, env["INPUT_WORKING-DIRECTORY"]?.trim() ?? "");

  const discovered = discoverStacks(root, { ignore: env.INPUT_IGNORE, onWarning: logWarning });
  const filtered = filterStacks(discovered, env.INPUT_STACKS);
  const diff = resolveDiff({
    cwd: root,
    base: env.INPUT_BASE,
    eventName: env.GITHUB_EVENT_NAME,
    eventPath: env.GITHUB_EVENT_PATH,
  });
  const affected = evaluateAffectedStacks({
    stacks: filtered,
    diff,
    globalDependencies: env["INPUT_GLOBAL-DEPENDENCIES"],
    workflowRef: env.GITHUB_WORKFLOW_REF,
  });

  logResolution(diff, affected.length);

  const stacks = JSON.stringify(
    affected.map((stack) => ({
      project: stack.project,
      stack: stack.stack,
      dir: stack.dir,
    })),
  );
  const count = String(affected.length);
  writeActionOutputs(env.GITHUB_OUTPUT, stacks, count);
  return { stacks, count };
}

function logResolution(diff: DiffResolution, affectedCount: number): void {
  if (diff.mode === "fallback") {
    const reason = escapeWorkflowCommandData(diff.reason);
    process.stdout.write(
      `::notice::Fallback mode (returning all ${affectedCount} filtered stacks): ${reason}\n`,
    );
    return;
  }

  process.stdout.write(
    `Diff mode: base=${diff.base}, changed files=${diff.changedFiles.length}, affected stacks=${affectedCount}\n`,
  );
}

function logWarning(message: string): void {
  process.stdout.write(`::warning::${escapeWorkflowCommandData(message)}\n`);
}

function escapeWorkflowCommandData(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function writeActionOutputs(outputFile: string | undefined, stacks: string, count: string): void {
  writeOutput(outputFile, "stacks", stacks);
  writeOutput(outputFile, "count", count);
}

function writeOutput(outputFile: string | undefined, name: string, value: string): void {
  if (outputFile === undefined || outputFile.length === 0) {
    process.stdout.write(`${name}=${value}\n`);
    return;
  }

  const delimiter = `ghadelimiter_${randomBytes(16).toString("hex")}`;
  appendFileSync(outputFile, `${name}<<${delimiter}\n${value}\n${delimiter}\n`, "utf8");
}

function main(): void {
  try {
    run();
  } catch (error) {
    // One annotation line is enough: GitHub prints it in the step log as well.
    process.stdout.write(`::error::${escapeWorkflowCommandData(formatError(error))}\n`);
    process.exitCode = 1;
  }
}

function formatError(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return `affected-pulumi-stacks-action: ${error.message}`;
  }
  return "affected-pulumi-stacks-action: failed to determine affected stacks";
}

function isDirectRun(): boolean {
  const entrypoint = process.argv[1];
  if (entrypoint === undefined || entrypoint.length === 0) {
    return false;
  }

  try {
    const entryUrl = pathToFileURL(realpathSync(entrypoint)).href;
    const moduleUrl = pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href;
    return entryUrl === moduleUrl;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  main();
}
