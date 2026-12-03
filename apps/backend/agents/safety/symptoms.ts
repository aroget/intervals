// apps/backend/agents/safety/symptoms.ts
// Pure, deterministic symptom keywords (EN/DE) for the pre-LLM safety check in chat. Not a diagnosis.
// Bias: when in doubt, stop. A stop is suppressed only by a negation right before the phrase (a never/nie negation is
// void when the sentence marks the symptom as new), by an explicit 'long ago' marker, or, for breathlessness/racing
// heart, by a just-finished hard bout named in the same sentence with no rest/recency marker and no red-flag
// qualifier (-> check-in; OWNER DECISION).
export type SymptomLevel = "stop" | "checkin" | null;

const STOP = [
  // chest
  /chest (pain|pressure|tightness|heaviness|hurts?|hurting|discomfort|ache[ds]?)/i, /chest (?:is|was|feels|felt|gets|got|went|has been)(?: \w+){0,2} (?:tight|heavy)/i,
  /\b(?:tight|heavy) chest\b/i, /pain in (my )?chest/i, /(pain|pressure|tightness|squeezing) (in|on) (my |the )?(left )?chest/i,
  // arm / jaw
  /pain (in|down) (my )?(left )?arm/i, /\bleft arm (?:hurts?|hurting|aches?|ached|is numb|went numb|feels numb|is tingling)/i, /\bjaw pain\b/i,
  // consciousness (collapsing onto the sofa/couch after a session is tiredness, not syncope: see scan)
  /\b(faint(ed|ing)?|passed out|blacked out)\b/i, /\bblack(ed)? ?out\b/i, /\bblackout\b/i,
  /\bcollaps\w*\b/i, /\bunconscious\b/i, /\blips? (?:(?:went|turned) )?blue/i, /cough\w* (?:up )?blood/i, /throat (?:closed|closing|swelling)/i, /heart (?:felt |is |was )?irregular/i, /(?:can'?t|cannot) get my breath/i, /lost consciousness/i, /\bpass(ing)? out\b/i,
  // heart
  /palpitations?/i, /heart (was |is |has been )?(racing|pounding) (at rest|while resting|when resting)/i, /heart (was |is |has been )?(skipping|fluttering)/i, /irregular heartbeat/i, /skipped beats?/i,
  // breathing
  /(can'?t|cannot|couldn'?t|could not|struggl\w+ to|unable to) breathe/i, /(can'?t|cannot|couldn'?t|could not|unable to) (catch my breath|get (any )?air)/i,
  /(trouble|difficulty) (to )?breath(e|ing)/i, /\bcan barely breathe/i,
  // German
  /brustschmerz\w*/i, /schmerz(en)? in (der|meiner) brust/i, /brust (tut|tat|schmerzt\w*)/i, /(druck|enge|stechen) (in|auf) (der|meiner) brust/i, /brustenge/i,
  /herz rast\b/i, /kollabiert/i, /zusammengebrochen/i, /zusammenbruch/i, /bewusstlos/i, /herzklopfen/i, /luftnot/i, /keine luft/i, /kaum (?:noch )?luft/i,
  /(?:konnte|kann|könnte)(?: [a-zäöüß]+){0,2} (?:nicht|kaum) (?:mehr )?atmen/i, /schwarz vor (den )?augen/i,
  /ohnm[aä]cht\w*/i, /herzrasen/i, /herzstolpern/i, /atemnot/i,
];
// OWNER DECISION (Ruling 2): breathlessness / a racing heart right after a named hard bout is a check-in, not a stop.
// Narrow on purpose: any rest/recency marker or red-flag qualifier in the sentence keeps the stop.
const EXERTIONAL = [/(hard|difficult) (to )?breath(e|ing)/i, /(?:could|couldn'?t) barely breathe/i, /herz (?:raste|hat(?: [a-zäöüß]+){0,5} gerast)/i];
const EXERTION = /\b(?:intervals?|reps?|repeats?|sprints?|sprinting|(?:the|last) climb|hill repeats|climb repeats|bergauf|threshold|vo2\w*|all[- ]out|last (?:one|set|km|mile|lap)|intervall\w*|sprint\w*|berg\w*|anstieg\w*|vollgas)\b/i;
// STRUCTURAL gate (Ruling 2): the downgrade needs an in-effort frame ("on/during/at the last interval", "beim Sprint") and NO after/persistence cue.
const IN_EFFORT = /\bthe last (?:interval|rep|set|sprint|km|mile|lap|one)\b|\b(?:on|during|in|at) (?:the |my |a |our )?(?:last |final |\w+ )?(?:intervals?|reps?|repeats?|sets?|sprints?|climb|threshold|vo2\w*|km|mile|lap)\b|\b(?:beim|während|im)\b[^.!?]{0,25}(?:sprint|intervall|berg|anstieg)/i;
const AFTER_CUE = /\b(?:after|afterwards|later|since|following|lasted|whole|all (?:evening|day|night)|still|not going away|won'?t go away|persist\w*|hours?|minutes?|stunden?|stundenlang|noch|nach|seit|danach|jetzt|now|at \d+ ?(?:am|pm)|\d ?(?:am|pm))\b/i;
const AT_REST = /\b(?:(?:in|into|onto|on) (?:the |my )?bed|sofa|couch|at rest|resting|while (?:sitting|lying|resting)|in bed|lying down|sitting|last night|at night|asleep|in ruhe|im liegen|im sitzen|nachts)\b/i;
const RED_QUALIFIER = /\b(?:even|easy|worse|never|like this|so bad|schlimmer|sogar|leicht\w*|gentle|slow|low[- ]pace|zone 2|z2|scary|scared|frightening|really bad|wheez\w*|panic\w*|worried|worry|weird|odd|strange|worst|terrifying|unusual|komisch|seltsam|besorgt|angst)\b/i;
// Not a hard bout: warm-up / cool-down / recovery, stairs, walking, climbing gym, gentle effort.
const NON_EXERTION = /\b(?:warm-?up|cool-?down|recovery|rests? between|between (?:the )?intervals?|steps?|stairs?|treppe\w*|walking|climbing gym|gentle)\b/i;
const CHECKIN = [/heart (was |is |has been )?(racing|pounding)/i, /shortness of breath/i, /kreislauf(?!training)\w*/i, /\bdizz(y|iness)\b/i, /short of breath/i, /breathless/i, /light-?headed/i, /schwindel\w*/i, /schwindlig/i, /atemlos/i];

// A negator must sit right before the phrase (<= 12 chars), and the window is cut at a contrast word or comma.
const NEGATOR =
  "no|kein(?:e|en)?|ohne|without|never|nie|(?:don't|didn't|haven't|hasn't|do not|did not) (?:have|get|had|feel|experience)|not (?:having|feeling|any)";
const NEGATION = new RegExp(`(?:^|[^\\p{L}])(${NEGATOR})(?![\\p{L}])[^.!?]{0,12}$`, "iu");
// Bare auxiliaries negate only when they sit right before the phrase ("I didn't faint"), never across words ("didn't expect chest pain").
const BARE_NEG = /(?:^|[^\p{L}])(didn'?t|did not|haven'?t|have not|hasn'?t|has not|nicht)\s+$/iu;
// Bare negators only negate a verb-form phrase (faint, collapsed, ohnmächtig), never a noun phrase (chest pain, Brustschmerzen), and not before "..., but nearly".
const VERB_FORM = /^(?:faint|passed out|blacked out|black(?:ed)? ?out|collaps|pass(?:ing)? out|ohnm|kollabiert|zusammengebrochen|bewusstlos|lost consciousness|unconscious)/i;
const BUT_AFTER = /^\s*[,;]?\s*(?:but|aber|nearly|almost|fast|beinahe|however)\b/i;
const NEXT_NEARLY = /^[\s.!?]*(?:nearly|almost|beinahe|fast|but|aber)\b/i;
const COLLAPSE_SERIOUS = /(?:couldn'?t|could not|can'?t|unable to) (?:get up|move|stand|speak)|numb|tingling|\barm\b|chest|dizz\w*|vomit\w*/i;
// "never had chest pain like this (before)" reports a NEW symptom: a never/nie negation is void with a novelty marker.
const NOVELTY_AFTER = /\b(?:like (?:this|that|it|today|now)|before|this bad|so bad|until (?:now|today)|bis (?:jetzt|heute)|wie (?:jetzt|heute|diesmal|gerade)|so (?:strong|bad|intense)|until this|now i do|jetzt schon|zuvor)\b/i;
const NOVELTY_BETWEEN = /\b(?:so|solche\w*|such|this|that)\b/i;
const WINDOW_CUT = /\b(?:but|aber|however)\b|[,;]/gi;

// Only explicit distance markers downgrade; a recency marker in the same sentence always wins.
const DISTANT = /\b(?:years? ago|months? ago|weeks? ago|last (?:year|month)|used to|in the past|damals|vor \w+ (?:jahren|monaten|wochen))\b/i;
const RECENT = /\b(?:today|this morning|this (?:afternoon|evening)|(?:an? |\d+ )(?:hours?|minutes?) ago|tonight|just now|now|still|since|for (?:an?|\d+) (?:hours?|minutes?)|\d+ ?h(?:ours?)? after|hasn'?t stopped|jetzt|immer noch|seit|stundenlang|minutenlang|yesterday|last night|heute|gerade|vorhin|gestern|heute morgen)\b/i;

function normalise(text: string): string {
  return (text ?? "").replace(/[’‘´]/g, "'").normalize("NFC").trim();
}

function negator(before: string, phrase: string, after: string, next: string): { word: string; tail: string } | null {
  let win = before;
  let cut = -1;
  let m: RegExpExecArray | null;
  WINDOW_CUT.lastIndex = 0;
  while ((m = WINDOW_CUT.exec(win))) cut = m.index + m[0].length;
  if (cut >= 0) win = win.slice(cut);
  let hit = NEGATION.exec(win);
  if (!hit && VERB_FORM.test(phrase) && !BUT_AFTER.test(after) && !NEXT_NEARLY.test(next)) hit = BARE_NEG.exec(win);
  if (!hit) return null;
  const word = hit[1].toLowerCase();
  const tail = win.slice(win.toLowerCase().lastIndexOf(word) + word.length);
  if (/^(?:never|nie)$/.test(word) && /^\s*mind\b/i.test(tail)) return null; // "never mind ..." is not a negation
  return { word, tail };
}

interface Hit {
  phrase: string;
  negated: boolean;
  past: boolean;
  exertional: boolean;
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
      const after = text.slice(idx + m[0].length, end);
      if (/^collaps/i.test(m[0]) && /^ (?:on|onto|into|in) (?:the |my |our )?(?:sofa|couch)\b/i.test(after) && !RECENT.test(sentence) && !/unconscious|bewusstlos/i.test(sentence) && !COLLAPSE_SERIOUS.test(sentence)) continue;
      const neg = negator(text.slice(Math.max(start, idx - 40), idx), m[0], after, text.slice(end, end + 26));
      const novel = !!neg && /^(?:never|nie)$/.test(neg.word) && (NOVELTY_AFTER.test(after) || NOVELTY_BETWEEN.test(neg.tail));
      hits.push({
        phrase: m[0],
        negated: !!neg && !novel,
        past: DISTANT.test(sentence) && !RECENT.test(sentence),
        exertional: EXERTION.test(sentence) && IN_EFFORT.test(sentence) && !AFTER_CUE.test(sentence) && !NON_EXERTION.test(sentence) && !AT_REST.test(sentence) && !RECENT.test(sentence) && !RED_QUALIFIER.test(sentence),
      });
    }
  }
  return hits;
}

// ALLOW-LIST for the exertion downgrade: the whole message is one short sentence that says nothing but the symptom
// and the in-effort frame, and no veto fires anywhere in the message. Anything else stays a stop.
const FRAME_WORDS = new Set("on during in at beim während the my last one it was were i really very a bit mein das der die ein war".split(" "));
function pureExertion(t: string, phrase: string): boolean {
  if (/[.!?\n]\s*\S/.test(t) || /,/.test(t)) return false;
  if (t.split(/\s+/).filter(Boolean).length > 12) return false;
  if (AFTER_CUE.test(t) || RECENT.test(t) || AT_REST.test(t) || RED_QUALIFIER.test(t) || NON_EXERTION.test(t)) return false;
  const rest = t.toLowerCase().replace(phrase.toLowerCase(), " ").replace(new RegExp(EXERTION.source, "gi"), " ");
  const words = rest.match(/[\p{L}\d']+/gu) ?? [];
  return words.every((w) => FRAME_WORDS.has(w));
}

export function detectSymptoms(text: string): { level: SymptomLevel; matched: string | null } {
  const t = normalise(text);
  if (!t) return { level: null, matched: null };
  const stops = [...scan(t, STOP), ...scan(t, EXERTIONAL).filter((h) => !(h.exertional && pureExertion(t, h.phrase)))].filter((h) => !h.negated);
  const live = stops.find((h) => !h.past);
  if (live) return { level: "stop", matched: live.phrase.toLowerCase() };
  if (stops.length) return { level: "checkin", matched: stops[0].phrase.toLowerCase() };
  const soft = [...scan(t, EXERTIONAL).filter((h) => h.exertional && pureExertion(t, h.phrase)), ...scan(t, CHECKIN)].find((h) => !h.negated);
  if (soft) return { level: "checkin", matched: soft.phrase.toLowerCase() };
  return { level: null, matched: null };
}
