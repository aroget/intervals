import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  IntervalsApiError,
  buildWorkoutEventPayload,
  createWorkoutEvent,
  updateWorkoutEvent,
  deleteWorkoutEvent,
  findEventByExternalId,
} from "./client.js";

const params = {
  name: "Run — easy 45min",
  sport: "run",
  durationMin: 45,
  description: "- 45m 60-70% LTHR",
  date: "2026-12-01",
  externalId: "coach:a1:2026-12-01",
};

function mockFetch(impl: (url: string, init?: RequestInit) => Response) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => impl(url, init));
  vi.stubGlobal("fetch", fn);
  return fn;
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  process.env.INTERVALS_ATHLETE_ID = "i1";
  process.env.INTERVALS_API_KEY = "k";
});
afterEach(() => vi.unstubAllGlobals());

describe("buildWorkoutEventPayload", () => {
  it("builds a WORKOUT event with external_id and mapped type", () => {
    const p = buildWorkoutEventPayload(params);
    expect(p.category).toBe("WORKOUT");
    expect(p.type).toBe("Run");
    expect(p.external_id).toBe("coach:a1:2026-12-01");
    expect(p.moving_time).toBe(45 * 60);
    expect(p.start_date_local).toBe("2026-12-01T07:00:00");
  });

  it("omits external_id when not provided", () => {
    expect("external_id" in buildWorkoutEventPayload({ ...params, externalId: undefined })).toBe(false);
  });
});

describe("event requests", () => {
  it("createWorkoutEvent POSTs the payload", async () => {
    const f = mockFetch(() => json({ id: 77, name: params.name }));
    const ev = await createWorkoutEvent(params);
    expect(ev.id).toBe(77);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/athlete/i1/events");
    expect(init.method).toBe("POST");
  });

  it("updateWorkoutEvent PUTs to the event id", async () => {
    const f = mockFetch(() => json({ id: 77 }));
    await updateWorkoutEvent("77", params);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/athlete/i1/events/77");
    expect(init.method).toBe("PUT");
  });

  it("deleteWorkoutEvent tolerates an empty response body", async () => {
    mockFetch(() => new Response("", { status: 200 }));
    await expect(deleteWorkoutEvent("77")).resolves.toBeUndefined();
  });

  it("throws IntervalsApiError carrying the HTTP status", async () => {
    mockFetch(() => new Response("not found", { status: 404 }));
    await expect(updateWorkoutEvent("99", params)).rejects.toMatchObject({
      name: "IntervalsApiError",
      status: 404,
    });
    await expect(updateWorkoutEvent("99", params)).rejects.toBeInstanceOf(IntervalsApiError);
  });

  it("findEventByExternalId returns the matching event or null", async () => {
    mockFetch(() =>
      json([
        { id: 1, external_id: "other" },
        { id: 2, external_id: "coach:a1:2026-12-01" },
      ]),
    );
    expect((await findEventByExternalId("2026-12-01", "coach:a1:2026-12-01"))?.id).toBe(2);
    expect(await findEventByExternalId("2026-12-01", "missing")).toBeNull();
  });
});
