import { describe, it, expect } from "vitest";
import { resolveRef, toNotebookOps } from "./toolOps.js";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "aaaaaaab-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const items = [{ id: A }, { id: B }];
const meta = { threadId: "99999999-9999-4999-8999-999999999999", messageAt: "2026-12-01T10:00:00.000Z" };

describe("resolveRef", () => {
  it("matches a unique prefix, with or without #", () => {
    expect(resolveRef("#aaaaaaaa", items)).toBe(A);
    expect(resolveRef("aaaaaaab", items)).toBe(B);
  });
  it("rejects ambiguous, short, unknown or missing refs", () => {
    expect(resolveRef("aaaaaa", items)).toBeNull(); // prefix of both
    expect(resolveRef("aaa", items)).toBeNull();
    expect(resolveRef("zzzzzzzz", items)).toBeNull();
    expect(resolveRef(undefined, items)).toBeNull();
  });
});

describe("toNotebookOps", () => {
  it("maps an add, stamping chat source, thread and message time, dropping undefined fields", () => {
    const { ops, badRefs } = toNotebookOps([{ op: "add", kind: "constraint", summary: "Dentist", startsOn: "2026-12-02", endsOn: "2026-12-02" }], items, meta);
    expect(badRefs).toEqual([]);
    expect(ops).toEqual([
      { op: "add", item: { kind: "constraint", summary: "Dentist", startsOn: "2026-12-02", endsOn: "2026-12-02", source: "chat", sourceThreadId: meta.threadId, sourceMessageAt: meta.messageAt } },
    ]);
  });
  it("maps an update to a patch of only the provided patchable fields", () => {
    const { ops } = toNotebookOps([{ op: "update", ref: "#aaaaaaaa", severity: 7, trend: "worse", evidence: "it got worse", kind: "event" }], items, meta);
    expect(ops).toEqual([{ op: "update", id: A, patch: { severity: 7, trend: "worse", evidence: "it got worse" } }]);
  });
  it("maps a resolve and keeps the evidence quote", () => {
    const { ops } = toNotebookOps([{ op: "resolve", ref: "aaaaaaab", evidence: "knee is fine now" }], items, meta);
    expect(ops).toEqual([{ op: "resolve", id: B, evidence: "knee is fine now" }]);
  });
  it("keeps indices stable for a bad ref by emitting an invalid placeholder", () => {
    const { ops, badRefs } = toNotebookOps(
      [{ op: "resolve", ref: "nope", evidence: "x y z w" }, { op: "add", kind: "preference", summary: "Hates treadmills" }],
      items,
      meta,
    );
    expect(badRefs).toEqual([0]);
    expect(ops).toHaveLength(2);
    expect((ops[0] as { id: string }).id).toBe("unresolved-ref");
  });
});
