import { describe, it, expect } from "vitest";
import { extractActionItems } from "./actionItems.js";

describe("extractActionItems", () => {
  it("returns the text unchanged when there's no ACTION_ITEMS block", () => {
    const text = "Great session today. Your HRV is trending well.";
    expect(extractActionItems(text)).toEqual({ cleanText: text, items: [] });
  });

  it("extracts a single item and strips the block from the text", () => {
    const text = `Nice work today.\n\nACTION_ITEMS:\n- How should I adjust tomorrow's workout?`;
    const result = extractActionItems(text);
    expect(result.cleanText).toBe("Nice work today.");
    expect(result.items).toEqual([
      "How should I adjust tomorrow's workout?",
    ]);
  });

  it("extracts up to 3 items and ignores extras beyond that", () => {
    const text = `Reply body.\nACTION_ITEMS:\n- Item one\n- Item two\n- Item three\n- Item four`;
    const result = extractActionItems(text);
    expect(result.items).toEqual(["Item one", "Item two", "Item three"]);
    expect(result.cleanText).toBe("Reply body.");
  });

  it("handles numbered-list style bullets", () => {
    const text = `Body text.\nACTION_ITEMS:\n1. First thing\n2. Second thing`;
    const result = extractActionItems(text);
    expect(result.items).toEqual(["First thing", "Second thing"]);
  });

  it("is case-insensitive on the marker", () => {
    const text = `Body.\naction_items:\n- Do this`;
    const result = extractActionItems(text);
    expect(result.items).toEqual(["Do this"]);
    expect(result.cleanText).toBe("Body.");
  });
});
