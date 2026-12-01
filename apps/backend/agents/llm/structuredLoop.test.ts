import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { StructuredValidationError, structuredLoop } from "./structuredLoop.js";
import type { Message } from "./types.js";

const schema = z.object({ n: z.number() });
const msgs: Message[] = [{ role: "system", content: "sys" }, { role: "user", content: "go" }];
const replies = (...r: string[]) => {
  const fn = vi.fn();
  r.forEach((x) => fn.mockResolvedValueOnce(x));
  return fn;
};

describe("structuredLoop", () => {
  it("returns the parsed value on the first valid reply", async () => {
    expect(await structuredLoop(msgs, schema, replies('{"n":1}'), { maxRetries: 3 })).toEqual({ n: 1 });
  });
  it("retries on invalid JSON and feeds the error back", async () => {
    const chatFn = replies("nope", '{"n":2}');
    expect(await structuredLoop(msgs, schema, chatFn, { maxRetries: 3 })).toEqual({ n: 2 });
    const second = chatFn.mock.calls[1][0] as Message[];
    expect(String(second[second.length - 1].content)).toContain("failed validation");
  });
  it("retries when the check reports a violation and feeds it back", async () => {
    const chatFn = replies('{"n":99}', '{"n":5}');
    const out = await structuredLoop(msgs, schema, chatFn, { maxRetries: 3, check: (p) => (p.n > 10 ? "n must be <= 10" : null) });
    expect(out).toEqual({ n: 5 });
    const second = chatFn.mock.calls[1][0] as Message[];
    expect(String(second[second.length - 1].content)).toContain("n must be <= 10");
  });
  it("throws StructuredValidationError when the check never passes", async () => {
    const chatFn = replies('{"n":99}', '{"n":98}', '{"n":97}');
    await expect(structuredLoop(msgs, schema, chatFn, { maxRetries: 3, check: () => "always wrong" })).rejects.toMatchObject({ name: "StructuredValidationError", violation: "always wrong" });
    expect(chatFn).toHaveBeenCalledTimes(3);
  });
  it("throws a plain error (not a validation error) when parsing never succeeds", async () => {
    const err = await structuredLoop(msgs, schema, replies("a", "b", "c"), { maxRetries: 3 }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(StructuredValidationError);
    expect(String(err.message)).toContain("Structured output failed after 3 attempts");
  });
  it("appends the JSON-only instruction to the first system message", async () => {
    const chatFn = replies('{"n":1}');
    await structuredLoop(msgs, schema, chatFn, { maxRetries: 3 });
    expect(String((chatFn.mock.calls[0][0] as Message[])[0].content)).toContain("single valid JSON object");
  });
});
