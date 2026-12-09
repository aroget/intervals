import { describe, it, expect } from "vitest";
import { canonicalSport } from "./sport.js";
describe("canonicalSport", () => {
  it.each([["Run", "run"], ["running", "run"], ["TrailRun", "run"], ["VirtualRun", "run"], ["Ride", "bike"], ["VirtualRide", "bike"], ["cycling", "bike"], ["bike", "bike"],
    ["Swim", "swim"], ["OpenWaterSwim", "swim"], ["WeightTraining", "strength"], ["strength", "strength"], ["rest", "rest"], ["Rowing", "rowing"]])("%s → %s", (a, b) => expect(canonicalSport(a)).toBe(b));
  it("keeps null/empty as null", () => { expect(canonicalSport(null)).toBeNull(); expect(canonicalSport("  ")).toBeNull(); });
});
