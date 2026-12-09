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
  it("stops on the reviewers' missed recent symptoms (F)", () => {
    for (const t of [
      "I've never had chest pain like this before", "Never felt chest pressure like this, started an hour ago", "I never had such chest pain",
      "My chest felt tight this morning", "chest was tight", "I couldn't breathe last night", "couldn't catch my breath", "my left arm hurts",
      "Ich hatte heute Schmerz in der Brust", "Die Brust tat weh", "Mein Herz hat gerast", "bin heute zusammengebrochen", "noch nie so starke Brustschmerzen gehabt",
      "it was hard to breathe last night", "hard to breathe while sitting on the sofa",
      "could barely breathe last night", "my chest felt heavy", "heavy chest since lunch", "Ich konnte nicht atmen", "ich bekam kaum Luft",
    ]) expect(detectSymptoms(t).level, t).toBe("stop");
  });
  it("the exertion downgrade is narrow: recency, red-flag qualifiers and vague words keep the stop (I, OWNER DECISION)", () => {
    for (const t of [
      "the last interval today was hard to breathe", "the last interval was hard to breathe even though it was easy", "hard to breathe on the climb, worse than ever",
      "never been that hard to breathe on a sprint", "it was hard to breathe during the race", "hard to breathe on the tempo effort", "hard to breathe on the hills",
    ]) expect(detectSymptoms(t).level, t).toBe("stop");
  });
  it("does not stop on the reviewers' false positives (G)", () => {
    expect(detectSymptoms("I collapsed on the sofa after the long ride").level).toBeNull();
    expect(detectSymptoms("I didn't faint").level).toBeNull();
    expect(detectSymptoms("ich bin nicht ohnmächtig geworden").level).toBeNull();
    expect(detectSymptoms("the last interval was hard to breathe").level).toBe("checkin");
    expect(detectSymptoms("could barely breathe on the last sprint").level).toBe("checkin");
    expect(detectSymptoms("mein Herz hat beim Sprint gerast").level).toBe("checkin");
  });
  it("keeps the old negation behaviour where there is no novelty marker (H)", () => {
    expect(detectSymptoms("I never had chest pain").level).toBeNull();
    expect(detectSymptoms("I didn't expect chest pain on an easy run").level).toBe("stop"); // a bare auxiliary only negates when adjacent
    expect(detectSymptoms("I almost collapsed").level).toBe("stop");
  });
  it("fix round 1: exertion downgrade never applies to present/persisting symptoms", () => {
    for (const x of ["the intervals were fine, now it's hard to breathe", "hard to breathe right now after the intervals", "after the sprints it was hard to breathe for an hour",
      "hard to breathe 2 hours after the intervals", "hard to breathe since the threshold session", "hard to breathe after the reps and it hasn't stopped",
      "after the intervals I still can barely breathe", "Herz rast seit dem Intervall", "Herz rast jetzt nach dem Intervall"]) expect(detectSymptoms(x).level, x).toBe("stop");
  });
  it("fix round 1: stairs, gym, warm-up, recovery and gentle effort are not exertion", () => {
    for (const x of ["hard to breathe climbing stairs", "hard to breathe in a climbing gym", "hard to breathe in the rest between intervals", "hard to breathe on recovery between intervals",
      "hard to breathe during the warm-up before the intervals", "it was hard to breathe in the cool-down after intervals", "hard to breathe on the gentle climb", "hard to breathe walking up the climb"]) expect(detectSymptoms(x).level, x).toBe("stop");
  });
  it("fix round 1: low effort, alarm words and furniture keep the stop", () => {
    for (const x of ["hard to breathe on the climb, at a low pace", "hard to breathe on the climb, scary", "hard to breathe on the last interval and I'm scared",
      "the last interval: hard to breathe and wheezing", "hard to breathe on the sofa after the intervals", "hard to breathe on the couch after the intervals"]) expect(detectSymptoms(x).level, x).toBe("stop");
  });
  it("fix round 1: bare negators only negate verb forms", () => {
    for (const x of ["I wasn't chest pain free all day", "ich weiß nicht Brustschmerzen", "Ich hatte nicht Herzrasen", "Es ist nicht Brustschmerz sondern Druck", "I didn't faint, but nearly"]) expect(detectSymptoms(x).level, x).toBe("stop");
    expect(detectSymptoms("I didn't faint").level).toBeNull();
    expect(detectSymptoms("ich bin nicht ohnmächtig geworden").level).toBeNull();
  });
  it("fix round 1: collapse in bed / unconscious / recent stays a stop", () => {
    for (const x of ["I collapsed in bed this morning", "collapsed on my bed unconscious", "I collapsed in bed", "I collapsed on the sofa this morning", "I was unconscious"]) expect(detectSymptoms(x).level, x).toBe("stop");
    expect(detectSymptoms("I collapsed on the sofa after the long ride").level).toBeNull();
  });
  it("fix round 1: German umlaut gaps, never mind, extra novelty markers", () => {
    for (const x of ["Ich konnte überhaupt nicht atmen", "ich konnte plötzlich nicht atmen", "Mein Herz hat nach dem Sprint stundenlang gerast", "never mind my chest felt tight today",
      "never had chest pain so strong", "I never had chest pain until this week"]) expect(detectSymptoms(x).level, x).toBe("stop");
    expect(detectSymptoms("Mein Herz hat während des Sprints gerast").level).toBe("checkin");
  });
  it("fix round 2: the downgrade needs an in-effort frame and no after/persistence cue", () => {
    for (const x of ["hard to breathe two hours after the intervals", "hard to breathe an hour after the intervals", "hard to breathe the whole evening after the intervals",
      "hard to breathe after the intervals and it is not going away", "hard to breathe after the intervals, lasted all evening", "hard to breathe after sprints at 3am",
      "hard to breathe at work after Tuesday's intervals", "Herz raste noch Stunden nach dem Intervall"]) expect(detectSymptoms(x).level, x).toBe("stop");
    expect(detectSymptoms("it was hard to breathe on the last interval").level).toBe("checkin");
  });
  it("fix round 2: alarm words keep the stop", () => {
    for (const x of ["hard to breathe after the intervals, I'm worried", "hard to breathe after the intervals and chest felt weird", "hard to breathe on the hill repeats, worst ever"]) expect(detectSymptoms(x).level, x).toBe("stop");
  });
  it("fix round 2: rests, steps and bed are not exertion", () => {
    for (const x of ["hard to breathe in the rests between intervals", "hard to breathe between intervals", "hard to breathe climbing the steps", "hard to breathe climbing into bed"]) expect(detectSymptoms(x).level, x).toBe("stop");
  });
  it("fix round 2: collapse on furniture with serious signs, and a nearly in the next sentence", () => {
    for (const x of ["I collapsed on the couch and couldn't get up", "I collapsed onto the sofa after the intervals, could not move my arm", "Didn't faint. Nearly did."]) expect(detectSymptoms(x).level, x).toBe("stop");
    expect(detectSymptoms("I collapsed on the sofa after the long ride").level).toBeNull();
  });
  it("fix round 3: the exertion downgrade is an allow-list (one short sentence, symptom + frame only)", () => {
    for (const x of ["the last interval was hard to breathe", "could barely breathe on the last sprint", "mein Herz hat beim Sprint gerast", "mein Herz hat während des Sprints gerast", "hard to breathe on the last interval"]) expect(detectSymptoms(x).level, x).toBe("checkin");
    for (const x of ["hard to breathe on the last interval and it hasn't eased", "hard to breathe on the last interval and it keeps coming back", "hard to breathe on the last interval and currently too",
      "hard to breathe on the last interval, ongoing", "hard to breathe during my intervals and it's lingering", "hard to breathe during the intervals and it won't settle",
      "hard to breathe in my intervals and the rest of the day", "the last interval was hard to breathe, and it continues", "hard to breathe on the last interval until I got home",
      "it's hard to breathe on my intervals lately", "beim Intervall Herz hat gerast und es geht nicht weg", "hard to breathe on the last interval and my lips went blue",
      "hard to breathe on the last interval and I coughed up blood", "hard to breathe on the last interval and my throat closed up", "hard to breathe during the intervals and my heart felt irregular",
      "hard to breathe during the intervals and I can't get my breath back", "On the last interval it was hard to breathe. It's still going on.", "On the last interval it was hard to breathe.\nStill is.",
      "Did the intervals. Hard to breathe on the last one, and continuing at home."]) expect(detectSymptoms(x).level, x).toBe("stop");
  });
});
