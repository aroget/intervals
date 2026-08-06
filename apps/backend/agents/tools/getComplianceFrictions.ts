/**
 * Tool: getComplianceFrictions
 * Detects patterns in workout compliance issues
 */
import { loadActivities, loadPrescribedWorkouts } from "../../db/loaders.js";
import { detectAllComplianceFrictions } from "../../data/processors/complianceFriction.js";
import type { AgentTool } from "../llm/types.js";

export const getComplianceFrictions: AgentTool<{ athleteId: string }, string> =
  {
    name: "getComplianceFrictions",
    description:
      "Identify compliance friction points (e.g., skipped key sessions, sport avoidance) to proactively address barriers",
    parametersJsonSchema: {
      type: "object",
      properties: {
        athleteId: {
          type: "string",
          description: "The athlete's ID",
        },
      },
      required: ["athleteId"],
    },
    async execute({ athleteId }) {
      const [workouts, activities] = await Promise.all([
        loadPrescribedWorkouts(athleteId, { daysBack: 28 }),
        loadActivities(athleteId, 28),
      ]);

      if (!workouts || workouts.length === 0) {
        return "No prescribed workouts in the last 28 days to analyze.";
      }

      const frictions = detectAllComplianceFrictions(workouts, activities);

      if (frictions.length === 0) {
        return "No compliance friction patterns detected. Athlete is following the plan well.";
      }

      const formatted = frictions
        .map((f) => {
          return `**${f.severity.toUpperCase()} Priority**\n${f.description}\n→ ${f.actionable}`;
        })
        .join("\n\n");

      return `Detected Compliance Frictions:\n\n${formatted}\n\nUse this to guide conversation and adjust future prescriptions.`;
    },
  };
