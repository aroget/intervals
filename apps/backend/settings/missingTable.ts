// apps/backend/settings/missingTable.ts
// Pure: is this a "migration not applied yet" error (safe to fall back to defaults) rather than a real failure?
export function isMissingTableError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const msg = (error.message ?? "").toLowerCase();
  return msg.includes("athlete_settings") || msg.includes("does not exist");
}
