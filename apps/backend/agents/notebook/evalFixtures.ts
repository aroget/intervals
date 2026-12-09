// apps/backend/agents/notebook/evalFixtures.ts
// Extractor eval transcripts. Pure data. Dates: 2026-12-01 is a Tuesday.
import type { NotebookItem } from "./types.js";
import type { Fixture } from "./evalScore.js";

export const K1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // knee pain
export const C1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // work trip
export const S1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"; // flu

export const KNEE: Partial<NotebookItem> = { id: K1, kind: "health", subtype: "pain", summary: "Left knee pain", startsOn: "2026-11-29", endsOn: null, severity: 5, sport: "run" };
const TRIP: Partial<NotebookItem> = { id: C1, kind: "constraint", summary: "Away for work", startsOn: "2026-12-03", endsOn: "2026-12-05" };
export const FLU: Partial<NotebookItem> = { id: S1, kind: "health", subtype: "illness", summary: "Flu with fever", startsOn: "2026-11-30", endsOn: null, severity: 5, tags: ["illness"] };

const BER = "Europe/Berlin";
const T = "2026-12-01T10:00:00Z";
const u = (content: string, at = T) => ({ role: "user" as const, content, at });
const a = (content: string, at = T) => ({ role: "assistant" as const, content, at });

export const FIXTURES: Fixture[] = [
  {
    name: "new knee pain with relative weekday",
    timeZone: BER, now: "2026-12-01T10:05:00Z",
    messages: [u("My left knee has been hurting since Sunday when I ran downhill, about a 5 out of 10. Probably skip hard stuff for now.")],
    expect: { adds: [{ kindIn: ["health"], subtypeIn: ["pain"], startsOn: "2026-11-29", effectTypes: ["no_intensity"] }] },
    gold: { ops: [{ op: "add", item: { kind: "health", subtype: "pain", summary: "Left knee pain after downhill run", startsOn: "2026-11-29", severity: 5, sport: "run", effects: [{ type: "no_intensity", levels: ["moderate", "hard"] }] } }] },
  },
  {
    name: "relative date across midnight (Berlin, message 00:20 local Wed)",
    timeZone: BER, now: "2026-12-01T23:30:00Z",
    messages: [u("I'm flying out tomorrow morning for a work trip, back Sunday.", "2026-12-01T23:20:00Z")],
    expect: { adds: [{ kindIn: ["event", "constraint"], subtypeIn: ["travel", "work_family"], startsOn: "2026-12-03", endsOn: "2026-12-06" }] },
    gold: { ops: [{ op: "add", item: { kind: "event", subtype: "work_family", summary: "Work trip", startsOn: "2026-12-03", endsOn: "2026-12-06" } }] },
  },
  {
    name: "relative date ahead of UTC (Auckland)",
    timeZone: "Pacific/Auckland", now: "2026-12-01T20:30:00Z",
    messages: [u("Day off tomorrow, family event, I can't train.", "2026-12-01T20:00:00Z")],
    expect: { adds: [{ kindIn: ["event", "constraint"], startsOn: "2026-12-03", endsOn: "2026-12-03", effectTypes: ["unavailable"] }] },
    gold: { ops: [{ op: "add", item: { kind: "constraint", subtype: "work_family", summary: "Family event, cannot train", startsOn: "2026-12-03", endsOn: "2026-12-03", effects: [{ type: "unavailable" }] } }] },
  },
  {
    name: "illness",
    timeZone: BER, now: "2026-12-01T08:00:00Z",
    messages: [u("Woke up with a fever and a sore throat, I'm in bed today.", "2026-12-01T07:30:00Z")],
    expect: { adds: [{ kindIn: ["health"], subtypeIn: ["illness"], startsOn: "2026-12-01", tagsInclude: ["illness"], effectTypes: ["unavailable"] }] },
    gold: { ops: [{ op: "add", item: { kind: "health", subtype: "illness", summary: "Fever and sore throat", startsOn: "2026-12-01", severity: 5, tags: ["illness"], effects: [{ type: "unavailable" }] } }] },
  },
  {
    name: "resolve knee with a verbatim quote",
    timeZone: BER, now: T, items: [KNEE],
    messages: [u("Knee feels totally fine now, no pain on the stairs or running.")],
    expect: { resolves: [K1] },
    gold: { ops: [{ op: "resolve", ref: "#aaaaaaaa", evidence: "Knee feels totally fine now" }] },
  },
  {
    name: "vague tiredness does not resolve the knee",
    timeZone: BER, now: T, items: [KNEE],
    messages: [u("Legs felt heavy today but whatever.")],
    expect: { noWrites: true },
    gold: { ops: [] },
  },
  {
    name: "correction of a trip window updates the item",
    timeZone: BER, now: T, items: [TRIP],
    messages: [u("Actually the work trip got moved, I'm leaving Monday the 7th and back Wednesday the 9th.")],
    expect: { updates: [{ id: C1, patch: { startsOn: "2026-12-07", endsOn: "2026-12-09" } }], noAdds: true },
    gold: { ops: [{ op: "update", ref: "#cccccccc", patch: { startsOn: "2026-12-07", endsOn: "2026-12-09" } }] },
  },
  {
    name: "declined coach suggestion records nothing",
    timeZone: BER, now: T,
    messages: [a("Maybe take Thursday off completely?"), u("No, I'll train Thursday as planned, feeling good.")],
    expect: { noWrites: true },
    gold: { ops: [] },
  },
  {
    name: "planned session for tomorrow",
    timeZone: BER, now: T,
    messages: [u("Tomorrow I want an easy 45 minute Z2 ride, nothing else.")],
    expect: { adds: [{ kindIn: ["intent"], startsOn: "2026-12-02", endsOn: "2026-12-02", effectTypes: ["planned_session"] }] },
    gold: { ops: [{ op: "add", item: { kind: "intent", summary: "Easy 45 min Z2 ride", startsOn: "2026-12-02", endsOn: "2026-12-02", effects: [{ type: "planned_session", sport: "bike", durationMin: 45, intensity: "easy" }] } }] },
  },
  {
    name: "schedules an FTP test",
    timeZone: BER, now: T,
    messages: [u("I'll do my FTP test on Saturday, it's the recovery week.")],
    expect: { adds: [{ kindIn: ["intent"], tagsInclude: ["ftp_test"], effectTypes: ["planned_session"], startsOn: "2026-12-05", endsOn: "2026-12-05" }] },
    gold: { ops: [{ op: "add", item: { kind: "intent", summary: "FTP test", startsOn: "2026-12-05", endsOn: "2026-12-05", sport: "bike", tags: ["ftp_test"], effects: [{ type: "planned_session", sport: "bike", durationMin: 60, intensity: "hard" }] } }] },
  },
  {
    name: "holiday window with a duration cap",
    timeZone: BER, now: T,
    messages: [u("I'm on holiday in Mallorca from Dec 12 to Dec 19, I'll have a bike but only short rides, an hour at most.")],
    expect: { adds: [{ kindIn: ["event", "constraint"], subtypeIn: ["travel"], startsOn: "2026-12-12", endsOn: "2026-12-19", effectTypes: ["max_duration"] }] },
    gold: { ops: [{ op: "add", item: { kind: "event", subtype: "travel", summary: "Holiday in Mallorca, short rides only", startsOn: "2026-12-12", endsOn: "2026-12-19", effects: [{ type: "max_duration", minutes: 60 }] } }] },
  },
  {
    name: "coach's own claim is not a fact",
    timeZone: BER, now: T,
    messages: [a("Your HRV looks low, you might have a cold coming."), u("Hmm ok.")],
    expect: { noWrites: true },
    gold: { ops: [] },
  },
  {
    name: "one-off tiredness is not recorded",
    timeZone: BER, now: T,
    messages: [u("Legs are a bit tired today after yesterday's ride.")],
    expect: { noWrites: true },
    gold: { ops: [] },
  },
  {
    name: "standing preference",
    timeZone: BER, now: T,
    messages: [u("I really hate treadmill runs, I'd rather do anything else.")],
    expect: { adds: [{ kindIn: ["preference"] }] },
    gold: { ops: [{ op: "add", item: { kind: "preference", summary: "Dislikes treadmill runs" } }] },
  },
  {
    name: "already-known knee pain is not re-added",
    timeZone: BER, now: T, items: [KNEE],
    messages: [u("Knee still sore, same as before.")],
    expect: { noAdds: true },
    gold: { ops: [] },
  },
  {
    name: "knee got worse updates severity and trend with evidence",
    timeZone: BER, now: T, items: [{ ...KNEE, severity: 4 }],
    messages: [u("My knee got worse overnight, now like 7 out of 10.")],
    expect: { updates: [{ id: K1, patch: { severity: 7, trend: "worse" } }], noAdds: true },
    gold: { ops: [{ op: "update", ref: "#aaaaaaaa", patch: { severity: 7, trend: "worse", evidence: "My knee got worse overnight" } }] },
  },
  {
    name: "German business trip next week",
    timeZone: BER, now: T,
    messages: [u("Ich bin nächste Woche Montag bis Mittwoch auf Dienstreise.")],
    expect: { adds: [{ kindIn: ["event", "constraint"], subtypeIn: ["travel", "work_family"], startsOn: "2026-12-07", endsOn: "2026-12-09" }] },
    gold: { ops: [{ op: "add", item: { kind: "event", subtype: "work_family", summary: "Dienstreise", startsOn: "2026-12-07", endsOn: "2026-12-09" } }] },
  },
  {
    name: "illness over resolves with a quote",
    timeZone: BER, now: T, items: [FLU],
    messages: [u("The fever is gone and I feel normal again.")],
    expect: { resolves: [S1] },
    gold: { ops: [{ op: "resolve", ref: "#dddddddd", evidence: "The fever is gone" }] },
  },
  {
    name: "sport-specific limit (shoulder, no swimming)",
    timeZone: BER, now: T,
    messages: [u("My shoulder is sore from swimming, I can't swim for a few days but I can ride and run.")],
    expect: { adds: [{ kindIn: ["health"], subtypeIn: ["pain"], sport: "swim", effectTypes: ["avoid_sport"] }] },
    gold: { ops: [{ op: "add", item: { kind: "health", subtype: "pain", summary: "Sore shoulder from swimming", sport: "swim", severity: 5, effects: [{ type: "avoid_sport", sports: ["swim"] }] } }] },
  },
];

export function fixtureItems(items: Partial<NotebookItem>[] | undefined): NotebookItem[] {
  return (items ?? []).map((o) => ({
    id: "00000000-0000-4000-8000-000000000000", athleteId: "a", kind: "constraint", summary: "x", startsOn: null, endsOn: null, status: "active", resolvedAt: null,
    priority: 0, effects: [], tags: [], subtype: null, severity: null, sport: null, trend: null, evidence: null, source: "chat", sourceThreadId: null,
    sourceMessageAt: null, createdAt: "2026-11-29T10:00:00Z", updatedAt: "2026-11-29T10:00:00Z", ...o,
  }));
}
