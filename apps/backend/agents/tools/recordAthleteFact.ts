// apps/backend/agents/tools/recordAthleteFact.ts
// Chat tool: the coach records what the athlete says into the notebook. Replaces saveMemory.
import { loadPrescribedWorkouts, loadProfile } from "../../db/loaders.js";
import { addDays, todayFor } from "../../utils/dates.js";
import { findConflicts, type Conflict } from "../notebook/conflicts.js";
import { refFor } from "../notebook/render.js";
import { applyNotebookOps, loadEffectThresholds, loadNotebook, loadPlanningNotebook } from "../notebook/store.js";
import { toNotebookOps, type ToolOpInput } from "../notebook/toolOps.js";
import type { AgentTool } from "../llm/types.js";

export interface RecordAthleteFactContext {
  threadId: string;
  /** Athlete-authored messages available as evidence this turn (recent user messages + the current one). */
  athleteMessages: string[];
  /** ISO instant of the current turn. */
  messageAt: string;
}

const MAX_OPS = 5;

export function makeRecordAthleteFact(ctx: RecordAthleteFactContext): AgentTool<{ athleteId: string; ops: ToolOpInput[] }, unknown> {
  return {
    name: "recordAthleteFact",
    description:
      "Record, correct or close a fact in the athlete's notebook (injury/pain, illness, travel or work windows, availability limits, a session they plan to do, preferences, races). Call it as soon as the athlete reveals something that should change how they are coached, using absolute YYYY-MM-DD dates. To update or resolve an existing item pass its ref (the [#xxxxxxxx] in the ATHLETE NOTEBOOK block). Resolving or relaxing an injury/illness item requires `evidence`: the athlete's own words, quoted verbatim from one of their messages. If the athlete says they will do an FTP test on a date, record an intent item tagged `ftp_test` with a planned_session (bike, hard) on that date. The result lists what was saved (`applied`), what was refused (`rejected`) and any upcoming prescribed workouts that now clash (`conflicts`).",
    parametersJsonSchema: {
      type: "object",
      properties: {
        athleteId: { type: "string" },
        ops: {
          type: "array",
          maxItems: MAX_OPS,
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["add", "update", "resolve"] },
              ref: { type: "string", description: "8-char id from the notebook block (update/resolve only)." },
              kind: { type: "string", enum: ["constraint", "health", "event", "intent", "preference"] },
              summary: { type: "string", description: "Short, self-contained statement (max 280 chars)." },
              startsOn: { type: ["string", "null"], description: "YYYY-MM-DD" },
              endsOn: { type: ["string", "null"], description: "YYYY-MM-DD; omit/null if open-ended. Never invent an end date." },
              subtype: { type: ["string", "null"], enum: ["pain", "illness", "travel", "work_family", "equipment_weather", "cycle", "other", null] },
              severity: { type: ["integer", "null"], description: "0-10; use 5 for an injury/illness when not stated." },
              sport: { type: ["string", "null"], enum: ["bike", "run", "swim", "strength", "other", null] },
              trend: { type: ["string", "null"], enum: ["better", "same", "worse", null] },
              tags: { type: "array", items: { type: "string" }, description: 'Use "illness" for any illness.' },
              effects: {
                type: "array",
                description:
                  'Only what the athlete actually restricts. Shapes: {"type":"unavailable"}; {"type":"max_duration","minutes":n}; {"type":"no_intensity","levels":["moderate"|"hard"]}; {"type":"avoid_sport","sports":[...]}; {"type":"planned_session","sport":"bike|run|swim|strength|other","durationMin":n,"intensity":"easy|moderate|hard"}.',
                items: { type: "object" },
              },
              priority: { type: "integer" },
              evidence: { type: ["string", "null"], description: "Verbatim athlete quote (required to resolve/relax health items)." },
            },
            required: ["op"],
          },
        },
      },
      required: ["athleteId", "ops"],
    },
    async execute({ athleteId, ops }) {
      const items = await loadNotebook(athleteId);
      const { ops: notebookOps, badRefs } = toNotebookOps((Array.isArray(ops) ? ops : []).slice(0, MAX_OPS), items, { threadId: ctx.threadId, messageAt: ctx.messageAt });
      const result = await applyNotebookOps(athleteId, notebookOps, { actor: "llm", athleteMessages: ctx.athleteMessages });
      const bad = new Set(badRefs);
      const rejected = result.rejected.map((r) => ({ index: r.index, reason: bad.has(r.index) ? "unknown_ref" : r.reason, detail: r.detail }));

      let conflicts: Conflict[] = [];
      if (result.applied.length) {
        const profile = await loadProfile(athleteId);
        const today = todayFor(profile.timezone ?? "UTC", new Date());
        const [prescribed, th] = await Promise.all([
          loadPrescribedWorkouts(athleteId, { from: today, to: addDays(today, 14) }),
          loadEffectThresholds(athleteId),
        ]);
        const after = await loadPlanningNotebook(athleteId, today, th);
        conflicts = findConflicts(
          after,
          prescribed.map((p) => ({ workoutDate: p.workoutDate, sport: p.sport, durationMin: p.durationMin, intensity: p.intensity })),
          th,
        );
      }
      return {
        applied: result.applied.map((a) => ({ index: a.index, type: a.type, ref: refFor(a.id) })),
        rejected,
        failed: result.failed.length,
        conflicts,
        note: "Only items listed in `applied` were saved. If `conflicts` is non-empty, tell the athlete which upcoming sessions clash and offer to adjust them with regenerateWorkout.",
      };
    },
  };
}
