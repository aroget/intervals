import { describe, it, expect, vi } from "vitest";
import { buildExtractorMessages, extractOps, extractorOpsToNotebookOps, type ExtractorMessage } from "./extractor.js";
import type { NotebookItem } from "./types.js";

const THREAD = "99999999-9999-4999-8999-999999999999";
const K1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const knee: NotebookItem = {
  id: K1, athleteId: "a", kind: "health", summary: "Left knee pain", startsOn: "2026-11-29", endsOn: null, status: "active", resolvedAt: null,
  priority: 0, effects: [], tags: [], subtype: "pain", severity: 5, sport: "run", trend: null, evidence: null, source: "chat",
  sourceThreadId: null, sourceMessageAt: null, createdAt: "2026-11-29T10:00:00Z", updatedAt: "2026-11-29T10:00:00Z",
};
const msg = (seq: number, role: "user" | "assistant", content: string, createdAt: string): ExtractorMessage => ({ seq, role, content, createdAt });
const meta = { threadId: THREAD, messageAt: "2026-12-01T10:00:00.000Z" };

describe("buildExtractorMessages", () => {
  it("dates every line in the athlete's local calendar (across midnight, ahead of UTC)", () => {
    const berlin = buildExtractorMessages({
      messages: [msg(1, "user", "flying out tomorrow", "2026-12-01T23:20:00Z")],
      items: [], timeZone: "Europe/Berlin", threadId: THREAD, now: new Date("2026-12-01T23:30:00Z"),
    });
    const text = berlin.map((m) => String(m.content)).join("\n");
    expect(text).toContain("Today (athlete local): 2026-12-02 Wednesday");
    expect(text).toContain("[2026-12-02 Wednesday] Athlete: flying out tomorrow");
    const auckland = buildExtractorMessages({
      messages: [msg(1, "user", "day off tomorrow", "2026-12-01T20:00:00Z")],
      items: [], timeZone: "Pacific/Auckland", threadId: THREAD, now: new Date("2026-12-01T21:00:00Z"),
    });
    expect(auckland.map((m) => String(m.content)).join("\n")).toContain("[2026-12-02 Wednesday] Athlete: day off tomorrow");
  });
  it("lists active items with refs and labels the coach's lines", () => {
    const text = buildExtractorMessages({
      messages: [msg(1, "assistant", "How is the knee?", "2026-12-01T09:00:00Z"), msg(2, "user", "better", "2026-12-01T09:01:00Z")],
      items: [knee], timeZone: "UTC", threadId: THREAD, now: new Date("2026-12-01T10:00:00Z"),
    }).map((m) => String(m.content)).join("\n");
    expect(text).toContain("[#aaaaaaaa] Left knee pain");
    expect(text).toContain("Coach: How is the knee?");
  });
  it("falls back to UTC for an invalid time zone", () => {
    const text = buildExtractorMessages({
      messages: [msg(1, "user", "hi there", "2026-12-01T10:00:00Z")], items: [], timeZone: "Not/AZone", threadId: THREAD, now: new Date("2026-12-01T10:00:00Z"),
    }).map((m) => String(m.content)).join("\n");
    expect(text).toContain("[2026-12-01 Tuesday] Athlete: hi there");
  });
});

describe("extractorOpsToNotebookOps", () => {
  it("stamps adds with the extractor source and thread", () => {
    const ops = extractorOpsToNotebookOps({ ops: [{ op: "add", item: { kind: "constraint", summary: "Dentist" } }] }, [], meta);
    expect(ops).toEqual([{ op: "add", item: { kind: "constraint", summary: "Dentist", source: "extractor", sourceThreadId: THREAD, sourceMessageAt: meta.messageAt } }]);
  });
  it("maps refs to ids for update and resolve", () => {
    const ops = extractorOpsToNotebookOps(
      { ops: [{ op: "update", ref: "#aaaaaaaa", patch: { severity: 7 } }, { op: "resolve", ref: "aaaaaaaa", evidence: "knee is fine now" }] }, [knee], meta);
    expect(ops).toEqual([{ op: "update", id: K1, patch: { severity: 7 } }, { op: "resolve", id: K1, evidence: "knee is fine now" }]);
  });
  it("accepts the evidence quote beside the patch and keeps one already inside it", () => {
    const beside = extractorOpsToNotebookOps({ ops: [{ op: "update", ref: "#aaaaaaaa", patch: { severity: 7 }, evidence: "it got worse" }] }, [knee], meta);
    expect(beside).toEqual([{ op: "update", id: K1, patch: { severity: 7, evidence: "it got worse" } }]);
    const inside = extractorOpsToNotebookOps({ ops: [{ op: "update", ref: "#aaaaaaaa", patch: { severity: 7, evidence: "inner" }, evidence: "outer" }] }, [knee], meta);
    expect(inside).toEqual([{ op: "update", id: K1, patch: { severity: 7, evidence: "inner" } }]);
  });
  it("turns unknown refs, junk and unknown op types into invalid ops, and ignores non-arrays", () => {
    const ops = extractorOpsToNotebookOps({ ops: [{ op: "resolve", ref: "nope" }, "junk", { op: "delete" }] }, [knee], meta);
    expect(ops).toEqual([{ op: "invalid" }, { op: "invalid" }, { op: "invalid" }]);
    expect(extractorOpsToNotebookOps({ ops: "x" }, [], meta)).toEqual([]);
    expect(extractorOpsToNotebookOps(null, [], meta)).toEqual([]);
  });
  it("caps the number of ops", () => {
    const many = { ops: Array.from({ length: 25 }, () => ({ op: "add", item: { kind: "preference", summary: "x" } })) };
    expect(extractorOpsToNotebookOps(many, [], meta)).toHaveLength(10);
  });
});

describe("extractOps", () => {
  it("skips the LLM when there is no athlete message", async () => {
    const llm = vi.fn();
    const r = await extractOps({ messages: [msg(1, "assistant", "hello", "2026-12-01T10:00:00Z")], items: [], timeZone: "UTC", threadId: THREAD, now: new Date("2026-12-01T10:00:00Z") }, llm);
    expect(llm).not.toHaveBeenCalled();
    expect(r).toEqual({ ops: [], athleteMessages: [] });
  });
  it("returns mapped ops and the athlete messages (the evidence pool), stamped with the last athlete message time", async () => {
    const llm = vi.fn().mockResolvedValue({ ops: [{ op: "add", item: { kind: "preference", summary: "Hates treadmills" } }] });
    const r = await extractOps(
      { messages: [msg(1, "user", "I hate treadmills", "2026-12-01T09:00:00Z"), msg(2, "assistant", "ok", "2026-12-01T09:01:00Z")], items: [], timeZone: "UTC", threadId: THREAD, now: new Date("2026-12-01T10:00:00Z") },
      llm,
    );
    expect(r.athleteMessages).toEqual(["I hate treadmills"]);
    expect(r.ops).toEqual([{ op: "add", item: { kind: "preference", summary: "Hates treadmills", source: "extractor", sourceThreadId: THREAD, sourceMessageAt: "2026-12-01T09:00:00.000Z" } }]);
  });
});
