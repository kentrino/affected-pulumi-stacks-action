import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const originalOutput = process.env.GITHUB_OUTPUT;

afterEach(() => {
  if (originalOutput === undefined) {
    delete process.env.GITHUB_OUTPUT;
  } else {
    process.env.GITHUB_OUTPUT = originalOutput;
  }
});

describe("entrypoint import", () => {
  it("does not execute main when the module is imported", async () => {
    delete process.env.GITHUB_OUTPUT;
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exitCode = process.exitCode;

    const loaded = await import("../src/index.js");

    expect(loaded.run).toEqual(expect.any(Function));
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(exitCode);

    stdout.mockRestore();
    stderr.mockRestore();
  });
});
