// apps/backend/agents/notebook/writeErrors.ts
// Pure: classify a Postgres/PostgREST write error. 23505 = unique violation (a concurrent identical add).
export function classifyWriteError(error: { code?: string | null; message?: string | null }): "duplicate" | "failed" {
  return error.code === "23505" ? "duplicate" : "failed";
}
