// apps/backend/agents/safety/symptoms.ts
// Pure, deterministic symptom keywords (EN/DE) for the pre-LLM safety check in chat. Not a diagnosis.
export type SymptomLevel = "stop" | "checkin" | null;

const STOP = [
  /chest (pain|pressure|tightness)/i, /pain in (my )?chest/i, /\b(faint(ed|ing)?|passed out|blacked out)\b/i, /palpitations?/i, /heart (is )?(racing|pounding)( at rest)?/i,
  /(can'?t|cannot|struggl\w+ to) breathe/i, /short(ness)? of breath (at rest|while resting|when resting)/i,
  /brustschmerz\w*/i, /schmerzen in der brust/i, /ohnm[aä]cht\w*/i, /herzrasen/i, /herzstolpern/i, /atemnot/i,
];
const CHECKIN = [/\bdizz(y|iness)\b/i, /short of breath/i, /breathless/i, /light-?headed/i, /schwindel\w*/i, /schwindlig/i, /atemlos/i];
const NEGATION = /\b(no|not|never|without|don'?t|didn'?t|haven'?t|hasn'?t|kein|keine|keinen|nie|ohne)\b[^.!?]{0,25}$/i;
const PAST = /\b(last (week|month|year)|years? ago|months? ago|weeks? ago|used to|once|in the past|before|damals|vor \w+ (jahren|monaten))\b|\b(had|was|were|hatte|war)\b/i;

function firstMatch(text: string, patterns: RegExp[]): { phrase: string; before: string; sentence: string } | null {
  for (const re of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const start = text.lastIndexOf(".", m.index) + 1;
    const end = text.indexOf(".", m.index);
    return { phrase: m[0], before: text.slice(Math.max(start, m.index - 40), m.index), sentence: text.slice(start, end === -1 ? text.length : end) };
  }
  return null;
}

export function detectSymptoms(text: string): { level: SymptomLevel; matched: string | null } {
  const t = (text ?? "").trim();
  if (!t) return { level: null, matched: null };
  const stop = firstMatch(t, STOP);
  if (stop) {
    if (NEGATION.test(stop.before)) return { level: null, matched: null };
    return { level: PAST.test(stop.sentence) ? "checkin" : "stop", matched: stop.phrase.toLowerCase() };
  }
  const soft = firstMatch(t, CHECKIN);
  if (soft && !NEGATION.test(soft.before)) return { level: "checkin", matched: soft.phrase.toLowerCase() };
  return { level: null, matched: null };
}
