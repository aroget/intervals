// apps/backend/utils/sport.ts
// Pure: one name per sport family, so "Run", "running" and Intervals' "VirtualRide" compare equal to the notebook's "run"/"bike".
export function canonicalSport(s: string | null | undefined): string | null {
  if (s == null) return null;
  const t = s.toLowerCase().replace(/[\s_-]+/g, "");
  if (!t) return null;
  if (t.includes("run") || t === "jog" || t === "jogging") return "run";
  if (t.includes("ride") || t.includes("bike") || t.includes("cycl")) return "bike";
  if (t.includes("swim")) return "swim";
  if (t.includes("strength") || t.includes("weight") || t === "gym") return "strength";
  return t;
}
