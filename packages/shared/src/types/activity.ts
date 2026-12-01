export interface Activity {
  id: string;
  athleteId: string;
  intervalsId: string | null;
  activityDate: string;
  sport: string | null;
  name: string | null;
  durationSecs: number | null;
  distanceM: number | null;
  tss: number | null;
  intensityFactor: number | null;
  atl: number | null; // Acute Training Load from Intervals.icu
  ctl: number | null; // Chronic Training Load from Intervals.icu
  avgHr: number | null;
  maxHr: number | null;
  avgPower: number | null;
  normalizedPower: number | null;
  joules: number | null; // total energy (kJ)
  gap: number | null; // Grade Adjusted Pace (m/s)
  decoupling: number | null; // aerobic decoupling (%)
  elevationM: number | null;
  notes: string | null;
  average_temp: number | null;
  athleteComments: string | null; // athlete's post-session notes
  rpe: number | null; // 1–10 athlete-reported RPE (Intervals.icu "feel")
  feel?: number | null; // Intervals.icu 1–5 feel
  sessionRpe?: number | null;
  icuChatId?: string | null;
  pairedEventId?: string | null; // calendar event id this activity was paired to
  sessionType: string | null; // key | endurance | recovery | rest (inferred from prescription or TSS)
  executionTag: string | null; // as_prescribed | harder_than_prescribed | easier_than_prescribed | unplanned | missed_prescription — deterministic, set by daily.ts
  reflectionNote: string | null; // athlete's own words on how the session went, captured via chat's saveWorkoutReflection tool
  paceLoad: number | null; // custom metric: pace * duration
  hrLoad: number | null; // custom metric: avg_hr * duration
  powerLoad: number | null; // custom metric: avg_power * duration
  efficiencyFactor: number | null; // custom metric: power_load / pace_load
}
