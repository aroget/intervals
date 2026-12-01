export interface UsageLike {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

/** One log line per LLM call: tokens (incl. provider-cached prompt tokens) and latency. Never logs message bodies. */
export function formatUsageLine(p: {
  label: string;
  model: string;
  usage?: UsageLike | null;
  ms: number;
}): string {
  const u = p.usage;
  if (!u) return `[llm] ${p.label} model=${p.model} usage=n/a ms=${p.ms}`;
  return `[llm] ${p.label} model=${p.model} prompt=${u.prompt_tokens ?? 0} cached=${u.prompt_tokens_details?.cached_tokens ?? 0} completion=${u.completion_tokens ?? 0} ms=${p.ms}`;
}
