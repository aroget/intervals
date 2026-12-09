# Working in this repo (notes for coding agents)

Single-athlete AI endurance-coaching app: Intervals.icu data → Supabase → Hono backend (`apps/backend`) → Next.js frontend (`apps/frontend`). Shared packages in `packages/*`. Read `apps/backend/ARCHITECTURE.md` for how the pieces fit and `docs/superpowers/next-steps.md` for what is built, what is unverified and what is next. Plans live in `docs/superpowers/plans/`, the design in `docs/superpowers/specs/`. Keep this file short and factual; add a line when you learn something that cost time.

## Commands
- Backend (run from `apps/backend`): `pnpm test` (vitest), `npx tsc --noEmit`, `pnpm test:tz` (timezone-sensitive tests). **vitest does not typecheck**: a test can pass at runtime and still fail `tsc`, so always run both.
- Frontend (`apps/frontend`): `npx tsc --noEmit`. There is no frontend test runner. `apps/frontend/AGENTS.md` warns this Next.js version has breaking changes; `node_modules/next/dist/docs` does not exist here, so copy patterns from an existing page.
- Rebuild shared packages after editing `packages/*`: `pnpm --filter @intervals/shared build` from the repo root.
- Run dev servers from the **repo root** (`pnpm --filter frontend dev`). The repo uses `node-linker=hoisted`, so binaries live in the root `node_modules/.bin` and `pnpm dev` inside `apps/frontend` can fail with `next: command not found` (a local fix is a symlink in `apps/frontend/node_modules/.bin`).
- macOS: **never `sed -i`** (it leaves `*.ts-E`/`*.bak` backups that get committed). Use the editor tool or a small script.
- `timeout` does not exist on macOS.

## Hard rules that exist for a reason
- **Unit-tested modules must not import `db/client.ts`** (it throws at import without Supabase env). Keep logic pure and pass data in; DB access lives in glue files (`store.ts`, `*Deps.ts`, `*Runner.ts`, routes, `agents/daily.ts`, loaders).
- **One write path per entity:** the notebook only through `applyNotebookOps` (`agents/notebook/store.ts`, pure planner in `ops.ts`); prescriptions only through `savePrescription` (`agents/prescriptions/`). Never delete-then-insert a prescription; never write FTP back automatically.
- **Safety can only tighten:** limits, thresholds and red flags never loosen automatically; LLM writers cannot resolve/relax protected health items or touch `red_flag` items (the `system`/`athlete_ui` actors can).
- **No owner-specific literals** in code (athlete ids, place names, FTP numbers, dates, emails). Per-athlete values are data (settings, profile). `agents/notebook/noOwnerLiterals.test.ts` scans listed paths; add new files to its `TARGETS`.
- **Never log message bodies or notebook text**; log counts, 8-char ids and error class names.
- "Today" is `todayFor(profile.timezone ?? "UTC", now)` from `utils/dates.ts`, never `new Date().toISOString().slice(0, 10)`. The profile timezone must be a real IANA zone (the owner's was `UTC` until 2026-12-01; check before trusting date logic).

## Database
- Migrations are plain SQL in `apps/backend/db/migrations/`, run **manually by the owner** in the Supabase SQL editor (`BEGIN; … COMMIT;`, `IF NOT EXISTS`, a `-- DOWN:` comment). Agents never run them and never write to the live DB unless asked. Tell the owner which migration a change needs; code that writes new columns fails until it is applied.
- **Every new table needs `ALTER TABLE … ENABLE ROW LEVEL SECURITY;` in its migration** (no policies: the backend uses the service key, which bypasses RLS). Without it the Supabase advisor flags the table as publicly readable. `enable_rls.sql` turned it on for all existing tables.
- `schema.sql` only has the base DDL; later columns live in migrations (and `activity_intervals`, `goal_milestones` have no DDL in the repo).
- PostgREST returns at most 1000 rows by default: use `count` queries or `.range()` when counting.
- A Supabase insert/update error is returned, not thrown. Check `{ error }`; `applyNotebookOps` returns `{ applied, rejected, failed }` instead of throwing.
- `activities.raw_data` holds the full Intervals activity (it includes `icu_rolling_ftp`, `icu_ftp`); `intensity_factor` is stored as a percentage (88.8), not a fraction. `activities.session_type` is never written: derive key sessions from `prescribed_workouts.session_type`.

## Libraries and gotchas
- zod 4: `.uuid()` is strict RFC (use real v4 UUIDs in fixtures); `.partial()` keeps `.default()` values (do not put defaults in patch schemas); use `z.iso.datetime({ offset: true })`.
- Intervals.icu: multi-day events have an **exclusive** `end_date_local`; pairing (`paired_event_id`) only happens when the execution is near the plan; the name match on `eventNameFor(...)` is the fallback; the sync window is 90 days (`sync:full`), older history needs the backfill scripts.
- Backend runs on **Vercel serverless** (300 s limit); the daily cycle runs on a **GitHub Actions cron** against `main`. Fire-and-forget work after a response can be killed: do work before the stream closes or rely on the cron catch-up.
- LLM calls: `structured()` takes an optional `check` and throws `StructuredValidationError` after retries; the coach falls back to a deterministic safe prescription. Provider is OpenRouter/DeepSeek via env (`LLM_MODEL`, `LLM_EXTRACT_MODEL`); tool JSON schemas with `type: [...]` arrays work there but may not on other providers.
- Chat symptom detection and red flags are deterministic code (`agents/safety/`); keep regexes conservative about negation/past tense but never downgrade a recent symptom.

## Working agreements with the owner
- Ask before outward-facing actions (pushing, merging, deleting data, applying migrations, hitting Intervals). Merging to `main` deploys (Vercel) and the cron runs `main` code the next morning.
- Plans are written before building (`superpowers:writing-plans`), executed task by task with a review for risky glue (safety, write paths, chat). Say plainly what was and was not verified live; most glue code here is only checked by `tsc` and reading.
- The owner watches token usage: prefer batching mechanical tasks in one subagent, reviewing risky ones separately, and stopping at clean checkpoints.
- **Always build features with the superpowers workflow:** `superpowers:brainstorming` (design, owner approval) → `superpowers:writing-plans` → `superpowers:subagent-driven-development` (implementer + reviewer per task, a stronger-model review for risky glue) → verification before claiming done. Do not skip steps because a change feels small; a bounded fix still gets a short design in chat and the owner's yes.
- **Before committing to any plan, have a second agent review it** (read-only, briefed to find flaws against the real code, not to confirm) and settle the findings before building. Check the reviewer's claims against the code yourself, apply the fixes, and send the revised version back for a second pass when the changes were substantial. The Phase 4 plan review caught several design errors this way.
- Run a read-only backtest or dry run on real data before storing anything derived from it (the Phase 4 backtest caught an `hrv_suppressed` rule that fired in 5 of 12 weeks).
