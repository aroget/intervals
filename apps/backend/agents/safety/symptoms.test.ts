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
  it("does not downgrade ordinary past-tense or recent mentions (A)", () => {
    for (const t of ["I had chest pain on my run this morning", "I was running and got chest pain", "ich hatte heute Brustschmerzen", "I fainted, it was scary", "I had chest pain yesterday", "I had chest pain years ago but today it is back"]) {
      expect(detectSymptoms(t).level, t).toBe("stop");
    }
    expect(detectSymptoms("Ich hatte vor zwei Jahren Brustschmerzen").level).toBe("checkin");
    expect(detectSymptoms("I used to faint as a kid").level).toBe("checkin");
  });
  it("scans every occurrence and every pattern (B)", () => {
    expect(detectSymptoms("I don't have chest pain but I fainted").level).toBe("stop");
    expect(detectSymptoms("no chest pain. later chest pain started").level).toBe("stop");
    expect(detectSymptoms("no chest pain, but heart racing at rest").level).toBe("stop");
  });
  it("negation is local (C)", () => {
    expect(detectSymptoms("I'm not sure why, but I have chest pain").level).toBe("stop");
    expect(detectSymptoms("I'm not sure why I have chest pain").level).toBe("stop");
    expect(detectSymptoms("no energy but fainted twice").level).toBe("stop");
    expect(detectSymptoms("I did not have any chest pain").level).toBeNull();
    expect(detectSymptoms("without chest pain").level).toBeNull();
    expect(detectSymptoms("keine Brustschmerzen").level).toBeNull();
  });
  it("handles iOS smart quotes and decomposed unicode (D)", () => {
    expect(detectSymptoms("I can\u2019t breathe").level).toBe("stop");
    expect(detectSymptoms("I don\u2019t have chest pain").level).toBeNull();
    expect(detectSymptoms("ich bin fast ohnma\u0308chtig geworden").level).toBe("stop");
  });
  it("does not treat training vocabulary as a symptom", () => {
    expect(detectSymptoms("heute Kreislauftraining im Studio").level).toBeNull();
  });
  it("catches the missed phrasings (E)", () => {
    const en = [
      "my chest hurts", "chest discomfort on the climb", "my chest is tight", "tight chest since lunch", "pressure on my chest", "squeezing in the left chest",
      "pain down my left arm", "jaw pain while running", "I blacked out", "total blackout", "I almost collapsed", "I lost consciousness", "I felt like I would pass out",
      "my heart is pounding at rest", "heart fluttering", "irregular heartbeat", "skipped beats", "I can't catch my breath", "unable to get air", "trouble breathing", "difficulty breathing",
    ];
    const de = ["meine Brust tut weh", "Druck in der Brust", "Stechen in meiner Brust", "Brustenge", "Schmerzen in der Brust", "ich bin kollabiert", "bewusstlos", "Herzklopfen", "Luftnot", "ich bekomme keine Luft", "schwarz vor den Augen"];
    for (const t of [...en, ...de]) expect(detectSymptoms(t).level, t).toBe("stop");
    for (const t of ["I feel lightheaded", "a bit dizzy", "short of breath after stairs", "shortness of breath after the intervals", "my heart was pounding on the hill repeats", "Kreislaufprobleme heute"]) expect(detectSymptoms(t).level, t).toBe("checkin");
  });
});
