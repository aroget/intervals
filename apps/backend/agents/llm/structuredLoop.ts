// apps/backend/agents/llm/structuredLoop.ts
// The retry loop behind structured(): parse + zod validation + an optional semantic check, with the failure fed back to the model.
import type { z } from "zod";
import type { Message } from "./types.js";

export class StructuredValidationError extends Error {
  constructor(public readonly violation: string) {
    super(`Structured output violated a constraint after retries: ${violation}`);
    this.name = "StructuredValidationError";
  }
}

const JSON_INSTRUCTION =
  "\n\nIMPORTANT: Respond with a single valid JSON object only. No markdown fences, no explanations, no text outside the JSON.";

export async function structuredLoop<T>(
  messages: Message[],
  schema: z.ZodType<T>,
  chatFn: (history: Message[]) => Promise<string>,
  opts: { maxRetries: number; check?: (parsed: T) => string | null },
): Promise<T> {
  const history: Message[] = messages.map((m, i) => (i === 0 && m.role === "system" ? { ...m, content: (m.content as string) + JSON_INSTRUCTION } : m));

  for (let attempt = 1; attempt <= opts.maxRetries; attempt++) {
    const raw = await chatFn(history);
    try {
      const parsed = schema.parse(JSON.parse(raw.trim()));
      const violation = opts.check?.(parsed) ?? null;
      if (violation) {
        if (attempt === opts.maxRetries) throw new StructuredValidationError(violation);
        history.push(
          { role: "assistant", content: raw },
          { role: "user", content: `Your response violates a hard constraint: ${violation}. Fix it and respond again with only the corrected JSON object.` },
        );
        continue;
      }
      return parsed;
    } catch (err) {
      if (err instanceof StructuredValidationError) throw err;
      if (attempt === opts.maxRetries) {
        throw new Error(`Structured output failed after ${opts.maxRetries} attempts. Last error: ${String(err)}\nLast response: ${raw}`);
      }
      history.push(
        { role: "assistant", content: raw },
        { role: "user", content: `Your response failed validation: ${String(err)}. Fix the JSON and respond again with only the corrected JSON object.` },
      );
    }
  }
  throw new Error("Unreachable");
}
