import { storeMemory } from "../../memory/embedder.js";
import type { AgentTool } from "../llm/types.js";

export const saveMemory: AgentTool<
  { athleteId: string; content: string },
  { saved: true }
> = {
  name: "saveMemory",
  description:
    "Store a durable fact about the athlete for future sessions — a preference, constraint, injury, life event, goal change, or anything else worth remembering beyond this conversation. Call this proactively as soon as the athlete reveals something like this; don't wait to be asked. Skip anything trivial, one-off, or already covered by the cross-session context already in view.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      athleteId: { type: "string" },
      content: {
        type: "string",
        description:
          "A concise, self-contained statement of the fact, written so it makes sense without the surrounding conversation (e.g. 'Has chronic left knee pain, avoids high-impact plyometrics').",
      },
    },
    required: ["athleteId", "content"],
  },
  async execute({ athleteId, content }) {
    await storeMemory({ athleteId, type: "note", content });
    return { saved: true };
  },
};
