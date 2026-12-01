/** Matches `Pulumi.<stack>.yaml` / `Pulumi.<stack>.yml` (a file name, not a path) and captures the stack name. */
export const STACK_CONFIG_FILE = /^Pulumi\.([^/]+)\.ya?ml$/;

/** Removes every leading `./` from a repo-relative POSIX path. */
export function stripLeadingDotSlash(filePath: string): string {
  let normalized = filePath;
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}
