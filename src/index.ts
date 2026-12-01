import { pathToFileURL } from "node:url";

const PLACEHOLDER_MESSAGE = "affected-pulumi-stacks-action";

/**
 * Placeholder action entrypoint.
 * Stack discovery and affected evaluation are added in later issues.
 */
export function run(): string {
  process.stdout.write(`${PLACEHOLDER_MESSAGE}\n`);
  return PLACEHOLDER_MESSAGE;
}

function isDirectRun(): boolean {
  const entrypoint = process.argv[1];
  if (entrypoint === undefined) {
    return false;
  }

  return import.meta.url === pathToFileURL(entrypoint).href;
}

if (isDirectRun()) {
  run();
}
