import { describe, it, expect } from "vitest";
import { classifyWriteError } from "./writeErrors.js";

describe("classifyWriteError", () => {
  it("treats a unique violation as a duplicate", () => {
    expect(classifyWriteError({ code: "23505", message: "duplicate key value violates unique constraint" })).toBe("duplicate");
  });
  it("treats everything else as a failure", () => {
    expect(classifyWriteError({ code: "42501", message: "permission denied" })).toBe("failed");
    expect(classifyWriteError({ message: "fetch failed" })).toBe("failed");
  });
});
