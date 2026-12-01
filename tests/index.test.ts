import { describe, expect, it, vi } from "vitest";
import { run } from "../src/index.js";

describe("entrypoint", () => {
  it("prints and returns the placeholder message", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    expect(run()).toBe("affected-pulumi-stacks-action");
    expect(write).toHaveBeenCalledWith("affected-pulumi-stacks-action\n");

    write.mockRestore();
  });
});
