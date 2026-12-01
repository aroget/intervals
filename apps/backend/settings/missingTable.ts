// apps/backend/settings/missingTable.ts
// Pure: is this a "migration not applied yet" error (safe to fall back to defaults) rather than a real failure?
// Deliberately narrow: a permission or any other error must never silently reset tightened safety thresholds.
const EXACT_MESSAGES = [
  /^could not find the table 'public\.athlete_settings' in the schema cache$/,
  /^relation "(public\.)?athlete_settings" does not exist$/,
];

export function isMissingTableError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const msg = (error.message ?? "").trim().toLowerCase();
  return EXACT_MESSAGES.some((re) => re.test(msg));
}
