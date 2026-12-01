// apps/backend/agents/safety/symptoms.ts
// Pure, deterministic symptom keywords (EN/DE) for the pre-LLM safety check in chat. Not a diagnosis.
// Bias: when in doubt, stop. A stop is only suppressed by an explicit negation right before the phrase, or by an
// explicit "long ago" marker with no recency marker in the same sentence.
export type SymptomLevel = "stop" | "checkin" | null;

const STOP = [
  // chest
  /chest (pain|pressure|tightness|hurts?|discomfort|is tight|feels tight)/i, /\btight chest\b/i, /pain in (my )?chest/i,
  /(pain|pressure|tightness|squeezing) (in|on) (my |the )?(left )?chest/i,
  // arm / jaw
  /pain (in|down) (my )?(left )?arm/i, /\bjaw pain\b/i,
  // consciousness
  /\b(faint(ed|ing)?|passed out|blacked out)\b/i, /\bblack(ed)? ?out\b/i, /\bblackout\b/i, /\bcollaps\w+/i, /lost consciousness/i, /\bpass(ing)? out\b/i,
  // heart
  /palpitations?/i, /heart (was |is |has been )?(racing|pounding) (at rest|while resting|when resting)/i, /heart (was |is |has been )?(skipping|fluttering)/i, /irregular heartbeat/i, /skipped beats?/i,
  // breathing
  /(can'?t|cannot|struggl\w+ to|unable to) breathe/i, /(can'?t|cannot|unable to) (catch my breath|get (any )?air)/i,
  /(hard|difficult|trouble|difficulty) (to )?breath(e|ing)/i,
  // German
  /brustschmerz\w*/i, /schmerzen in (der|meiner) brust/i, /brust (tut|schmerzt)/i, /(druck|enge|stechen) (in|auf) (der|meiner) brust/i, /brustenge/i,
  /kollabiert/i, /bewusstlos/i, /herzklopfen/i, /luftnot/i, /keine luft/i, /schwarz vor (den )?augen/i,
  /ohnm[aä]cht\w*/i, /herzrasen/i, /herzstolpern/i, /atemnot/i,
];
const CHECKIN = [/heart (was |is |has been )?(racing|pounding)/i, /shortness of breath/i, /kreislauf(?!training)\w*/i, /\bdizz(y|iness)\b/i, /short of breath/i, /breathless/i, /light-?headed/i, /schwindel\w*/i, /schwindlig/i, /atemlos/i];

// A negator must sit right before the phrase (<= 12 chars), and the window is cut at a contrast word or comma.
const NEGATOR =
  "no|kein(?:e|en)?|ohne|without|never|nie|(?:don't|didn't|haven't|hasn't|do not|did not) (?:have|get|had|feel|experience)|not (?:having|feeling|any)";
const NEGATION = new RegExp(`(?:^|[^\\p{L}])(?:${NEGATOR})(?![\\p{L}])[^.!?]{0,12}$`, "iu");
const WINDOW_CUT = /\b(?:but|aber|however)\b|[,;]/gi;

// Only explicit distance markers downgrade; a recency marker in the same sentence always wins.
const DISTANT = /\b(?:years? ago|months? ago|weeks? ago|last (?:year|month)|used to|in the past|damals|vor \w+ (?:jahren|monaten|wochen))\b/i;
const RECENT = /\b(?:today|this morning|tonight|just now|yesterday|last night|heute|gerade|vorhin|gestern|heute morgen)\b/i;

function normalise(text: string): string {
  return (text ?? "").replace(/[’‘´]/g, "'").normalize("NFC").trim();
}

function isNegated(before: string): boolean {
  let win = before;
  let cut = -1;
  let m: RegExpExecArray | null;
  WINDOW_CUT.lastIndex = 0;
  while ((m = WINDOW_CUT.exec(win))) cut = m.index + m[0].length;
  if (cut >= 0) win = win.slice(cut);
  return NEGATION.test(win);
}

interface Hit {
  phrase: string;
  negated: boolean;
  past: boolean;
}

/** Every occurrence of every pattern, with its negation / distance status. */
function scan(text: string, patterns: RegExp[]): Hit[] {
  const hits: Hit[] = [];
  for (const re of patterns) {
    for (const m of text.matchAll(new RegExp(re.source, "gi"))) {
      const idx = m.index ?? 0;
      const start = Math.max(text.lastIndexOf(".", idx), text.lastIndexOf("!", idx), text.lastIndexOf("?", idx), text.lastIndexOf("\n", idx)) + 1;
      const ends = [".", "!", "?", "\n"].map((c) => text.indexOf(c, idx)).filter((i) => i !== -1);
      const end = ends.length ? Math.min(...ends) : text.length;
      const sentence = text.slice(start, end);
      hits.push({
        phrase: m[0],
        negated: isNegated(text.slice(Math.max(start, idx - 40), idx)),
        past: DISTANT.test(sentence) && !RECENT.test(sentence),
      });
    }
  }
  return hits;
}

export function detectSymptoms(text: string): { level: SymptomLevel; matched: string | null } {
  const t = normalise(text);
  if (!t) return { level: null, matched: null };
  const stops = scan(t, STOP).filter((h) => !h.negated);
  const live = stops.find((h) => !h.past);
  if (live) return { level: "stop", matched: live.phrase.toLowerCase() };
  if (stops.length) return { level: "checkin", matched: stops[0].phrase.toLowerCase() };
  const soft = scan(t, CHECKIN).find((h) => !h.negated);
  if (soft) return { level: "checkin", matched: soft.phrase.toLowerCase() };
  return { level: null, matched: null };
}
