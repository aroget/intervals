// apps/backend/agents/prescriptions/constraints.ts
// Pure: the hard constraints a day's prescription must respect. Phase 3a fills them from readiness only;
// Phase 3b merges notebook effects into the same shape.
export type Level = "moderate" | "hard";
export type Readiness = "high" | "moderate" | "low" | "rest";

export interface DayConstraints {
  restOnly: boolean;
  maxDurationMin: number | null;
  noIntensity: Level[];
  sportRestrictions: Record<string, Level[]>;
  avoidSports: string[];
  reasons: string[];
}

export function constraintsFromReadiness(readiness: Readiness): DayConstraints {
  const base: DayConstraints = { restOnly: false, maxDurationMin: null, noIntensity: [], sportRestrictions: {}, avoidSports: [], reasons: [] };
  if (readiness === "rest") return { ...base, restOnly: true, reasons: ["readiness is rest"] };
  if (readiness === "low") return { ...base, noIntensity: ["hard"], reasons: ["readiness is low"] };
  return base;
}

export function violations(rx: { sport: string | null; durationMin: number | null; intensity: string | null }, c: DayConstraints): string[] {
  const out: string[] = [];
  if (c.restOnly && rx.intensity !== null && rx.intensity !== "rest") out.push("a rest day is required");
  if (c.maxDurationMin !== null && rx.durationMin !== null && rx.durationMin > c.maxDurationMin) out.push(`${rx.durationMin} min exceeds the ${c.maxDurationMin} min cap`);
  if (rx.intensity && (c.noIntensity as string[]).includes(rx.intensity)) out.push(`${rx.intensity} intensity is not allowed`);
  if (rx.sport && rx.intensity && (c.sportRestrictions[rx.sport] as string[] | undefined)?.includes(rx.intensity)) out.push(`${rx.intensity} ${rx.sport} is not allowed`);
  if (rx.sport && rx.intensity !== "rest" && c.avoidSports.includes(rx.sport)) out.push(`${rx.sport} should be avoided`);
  return out;
}
