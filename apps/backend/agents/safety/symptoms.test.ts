import { describe, it, expect } from "vitest";
import { detectSymptoms } from "./symptoms.js";

describe("detectSymptoms", () => {
  it("stops on an unambiguous current symptom (English and German)", () => {
    for (const t of ["I have chest pain when I run", "I almost fainted this morning", "my heart is racing at rest, palpitations", "Brustschmerzen beim Laufen", "Herzrasen in Ruhe", "ich bin fast ohnmächtig geworden"]) {
      expect(detectSymptoms(t).level).toBe("stop");
    }
  });
  it("only checks in for ambiguous symptoms", () => {
    for (const t of ["feeling a bit dizzy today", "I'm short of breath after stairs", "mir ist schwindelig"]) expect(detectSymptoms(t).level).toBe("checkin");
  });
  it("downgrades past-tense mentions and ignores negations", () => {
    expect(detectSymptoms("I had chest pain years ago, it was a pulled muscle").level).toBe("checkin");
    expect(detectSymptoms("no chest pain, just sore legs").level).toBeNull();
    expect(detectSymptoms("I never had chest pain").level).toBeNull();
    expect(detectSymptoms("kein Herzrasen, alles gut").level).toBeNull();
  });
  it("is quiet otherwise", () => {
    expect(detectSymptoms("great run today, legs felt strong").level).toBeNull();
    expect(detectSymptoms("").level).toBeNull();
  });
});
