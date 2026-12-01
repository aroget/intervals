import { describe, it, expect } from "vitest";
import { formatUsageLine } from "./usage.js";

describe("formatUsageLine", () => {
  it("formats prompt, cached and completion tokens", () => {
    expect(
      formatUsageLine({
        label: "coach",
        model: "m1",
        usage: { prompt_tokens: 1200, completion_tokens: 300, prompt_tokens_details: { cached_tokens: 900 } },
        ms: 2500,
      }),
    ).toBe("[llm] coach model=m1 prompt=1200 cached=900 completion=300 ms=2500");
  });
  it("handles providers that return no usage", () => {
    expect(formatUsageLine({ label: "chat", model: "m1", usage: null, ms: 10 })).toBe("[llm] chat model=m1 usage=n/a ms=10");
  });
  it("defaults missing cached tokens to 0", () => {
    expect(formatUsageLine({ label: "x", model: "m", usage: { prompt_tokens: 5, completion_tokens: 1 }, ms: 1 })).toContain("cached=0");
  });
});
