# Intervals Agent Ecosystem

Multi-agent fitness coaching system built on Intervals.icu data with daily adaptation via GitHub Actions cron. Prescribes workouts, analyzes recovery, and provides conversational coaching with semantic memory.

## Architecture

**Agent Flow**: `Intervals.icu sync → Processors (no LLM) → Recovery Agent → Coach Agent → Semantic memory`

**Automation Schedule**:

- **Daily 6am UTC**: Data sync (`pnpm sync`) — pulls latest from Intervals.icu
- **Daily 6:30am UTC**: Daily analysis (`pnpm analyze`) — prescribes today's workout with fresh recovery data

This architecture provides **daily adaptation**: today's workout always reflects current recovery status. No future prescriptions are generated - the system focuses on adapting to the athlete's actual state each morning.

## Tech Stack

### Backend (`apps/backend/`)

- **Runtime**: Node.js with tsx watch mode
- **Framework**: Hono v4.12.21 (lightweight web framework)
- **Database**: Supabase (PostgreSQL with pgvector)
- **LLM**: OpenAI SDK 6.38.0 (model-agnostic adapter)
- **Validation**: Zod 4.4.3
- **Type Safety**: TypeScript 5.x ESM

### Frontend (`apps/frontend/`)

- **Next.js**: 16.2.6 (App Router, React Server Components)
- **React**: 19.2.4
- **Tailwind CSS**: v4
- **Data Fetching**: SWR 2.4.1
- **Charts**: Recharts 3.8.1
- **i18n**: next-intl 4.12.0

### Shared Packages

- `@intervals/shared` → Zod schemas, type definitions, formatters, validators
- `@intervals/brand` → Brand guidelines, colors (light/dark), design tokens
- `@intervals/constants` → SPORTS metadata, INTENSITY_LEVELS, training cycles
- `@intervals/ui` → Reusable React components
- `@intervals/db` → Database utilities (future)

## Setup

### Prerequisites

- Node.js 20+
- pnpm 10.20.0
- Supabase account
- Intervals.icu account with API key

### Environment Variables

Create `.env` in `apps/backend/`:

```bash
# Database
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_KEY=your-service-key

# Intervals.icu API
INTERVALS_ATHLETE_ID=your-athlete-id
INTERVALS_API_KEY=your-api-key

# LLM Configuration
LLM_BASE_URL=          # empty for OpenAI, or any OpenAI-compatible URL
LLM_API_KEY=your-key
LLM_MODEL=gpt-4o       # or any compatible model
LLM_EMBED_MODEL=text-embedding-3-small
```

### Installation

```bash
# Install dependencies
pnpm install

# Build shared packages
pnpm --filter @intervals/shared build
pnpm --filter @intervals/brand build
pnpm --filter @intervals/constants build

# Run database migrations (see Database section)
```

### Development

```bash
# Backend API server (port 3001)
cd apps/backend
pnpm dev

# Frontend dev server (port 3000)
cd apps/frontend
pnpm dev
```

## Database

### Running Migrations

Execute SQL files in Supabase SQL Editor in order:

1. `apps/backend/db/migrations/001_initial_schema.sql` — Core tables
2. `apps/backend/db/migrations/002_*.sql` — Subsequent migrations
3. `apps/backend/db/migrations/003_activity_intervals.sql` — Interval data

### Schema Overview

**Core Tables**:

- `athletes` — Athlete profiles (name, intervals_icu_id, cycle_start_date)
- `wellness` — Daily HRV, RHR, sleep data
- `activities` — Completed workouts from Intervals.icu
- `activity_intervals` — Detailed interval breakdowns with sport-specific metrics
- `prescribed_workouts` — AI-generated workout plans
- `daily_analyses` — Recovery analysis + readiness scores
- `agent_memories` — Semantic memory with pgvector embeddings
- `chat_messages` — Conversational history

**Key Features**:

- `pgvector` extension for semantic search (1536-dimension embeddings)
- `CASCADE DELETE` on activity_id for data integrity
- Indexes optimized for time-series queries

## Scripts & Commands

### Data Sync

```bash
# Sync recent data from Intervals.icu (fast, runs daily)
cd apps/backend
pnpm sync

# Full sync (slower, includes historical data)
pnpm sync:full
```

### Daily Analysis

```bash
# Run recovery analysis + workout prescription
cd apps/backend
pnpm analyze
```

### Interval Data

```bash
# Backfill intervals for historical activities
cd apps/backend
npx tsx scripts/backfill-intervals.ts --days=90

# Test interval fetching for specific activity
npx tsx scripts/test-intervals.ts <activity_id>
```

### Morning Automation

```bash
# Combined sync + analysis (runs via GitHub Actions)
cd apps/backend
pnpm morningsync
```

## Key Features

### 1. Recovery Analysis

- **HRV Trend Detection**: 7-day rolling average with deviation tracking
- **Readiness Score**: 0-100 composite metric from HRV, RHR, sleep, training load
- **Pattern Recognition**: Detects chronic fatigue, overtraining, illness
- **Adaptation Suggestions**: Recommends workout adjustments based on recovery state

### 2. Workout Prescription

- **4-Week Training Cycle**: Base → Build → Peak → Recovery
- **Sport-Specific**: Run, bike, swim, strength, cross-training
- **Intensity Management**: Progressive overload with recovery weeks
- **Time-Based**: Respects athlete's weekly time budget
- **Context-Aware**: Considers cycle position, readiness, compliance history

### 3. Interval Analysis

- **Automatic Fetching**: Syncs interval data from Intervals.icu
- **Sport-Specific Metrics**:
  - **Running**: pace, heart rate, cadence, stride length, vertical oscillation, ground contact time
  - **Cycling**: speed, heart rate, cadence, power, normalized power, decoupling
- **AI Integration**: Coach analysis includes interval execution quality
- **Structured Workout Detection**: Identifies intervals vs. unstructured sessions

### 4. Conversational Coach

- **Tool-Based Architecture**: Never dumps data into context, queries on-demand
- **Semantic Memory**: Stores summaries with pgvector for cross-session continuity
- **Thread Management**: Maintains conversation history, summarizes long threads
- **Fitness-Only Scope**: Politely redirects off-topic questions

### 5. Training Quality Score (TQS)

0-100 composite metric computed daily from:

- **Fitness Base** (25%): Aerobic efficiency, Z2 decoupling
- **Progressive Overload** (25%): Week-over-week TSS trend
- **Consistency** (25%): Sessions completed vs. baseline
- **Load Management** (25%): Foster monotony + ACWR

## API Endpoints

### Analysis

- `GET /analysis/:athleteId/daily` — Run daily recovery + prescription
- `GET /analysis/:athleteId/daily-window` — Recent analyses
- `GET /analysis/:athleteId/activity-analysis/:activityId` — AI post-workout analysis
- `GET /analysis/:athleteId/block` — Current 4-week block overview

### Activities

- `GET /activities/:activityId` — Activity details with intervals

### Chat

- `POST /chat` — Conversational coach (non-streaming)
- `POST /chat/stream` — Conversational coach (streaming)

### Wellness & Workouts

- `GET /wellness/:athleteId` — Wellness data
- `GET /workouts/:athleteId` — Prescribed workouts

## Development Patterns

### Data Flow

1. **Intervals.icu API** (camelCase)
2. → **Mapper** (`toRow`) → **Database** (snake_case)
3. → **Loader** (`fromRow`) → **TypeScript Types** (camelCase)
4. → **Processors** (deterministic calculations, no LLM)
5. → **Agents** (LLM-powered decisions)

### Critical Rules

- **All LLM calls go through adapter**: `apps/backend/agents/llm/adapter.ts`
- **Always use mappers**: `apps/backend/data/intervals/mapper.ts` for DB transformations
- **Never do arithmetic in LLM prompts**: Use processors instead
- **Static imports only**: No dynamic imports except for lazy-loading
- **Centralized utilities**: Date ops in `utils/dates.ts`, HTTP helpers in `utils/http.ts`

### Component Architecture (Frontend)

- **One component per file** — max 500 lines
- **"use client" directive** for interactive components
- **Composition over monoliths**: Break large components into smaller focused ones
- **Shared components**: Import from `@intervals/ui`

## Training Cycle Logic

**Week 1** (Base): Foundation building, moderate volume
**Week 2** (Build): Progressive overload, increased intensity
**Week 3** (Peak): Highest volume/intensity of cycle
**Week 4** (Recovery): 40-50% volume reduction, no hard sessions

The coach agent MUST respect Week 4 as recovery — this is a hard rule, not a suggestion.

## Model-Agnostic LLM Adapter

The system supports any OpenAI-compatible API via environment variables:

```bash
# OpenAI (default)
LLM_BASE_URL=
LLM_API_KEY=sk-...
LLM_MODEL=gpt-4o

# Local model (Ollama, LM Studio, etc.)
LLM_BASE_URL=http://localhost:11434/v1
LLM_API_KEY=ollama
LLM_MODEL=llama3.1:70b

# Cloud alternative (Together, Groq, etc.)
LLM_BASE_URL=https://api.together.xyz/v1
LLM_API_KEY=...
LLM_MODEL=meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo
```

All agents use the same adapter functions:

- `chat(messages, options)` — Simple completion
- `structured(messages, schema)` — Zod-validated structured output
- `runWithTools(messages, tools)` — Tool-calling agent
- `embed(text)` — Generate embeddings

## Deployment

### Backend

- Deployed on Vercel (Edge Functions)
- Environment variables set in Vercel dashboard
- Automatic deployment on push to `main`

### Frontend

- Deployed on Vercel (Next.js App Router)
- Environment variables set in Vercel dashboard
- Automatic preview deployments on PR

### GitHub Actions

Daily cron jobs run:

- `.github/workflows/morning-sync.yml` — Data sync + analysis

## Troubleshooting

### Sync Issues

```bash
# Check Intervals.icu credentials
curl -u "API_BASIC_<key>::" "https://intervals.icu/api/v1/athlete/<id>"

# Run sync with verbose logging
cd apps/backend
pnpm sync
```

### Interval Backfill

```bash
# If intervals not appearing, check:
1. Activity is analyzed in Intervals.icu (structured workout)
2. Backfill script completed without errors
3. Database has activity_intervals table

# Re-run backfill for specific date range
npx tsx scripts/backfill-intervals.ts --days=7
```

### TypeScript Errors

```bash
# Check for type errors
cd apps/backend
npx tsc --noEmit

# Rebuild shared packages if types are stale
cd ../..
pnpm --filter @intervals/shared build
```

## Contributing

### Code Style

- ESM modules with `.js` extensions on relative imports
- Strict TypeScript mode
- Prettier formatting (automatic on save)
- No abbreviations in user-facing text (full words: "heart rate" not "hr")

### Before Committing

1. Run TypeScript check: `npx tsc --noEmit`
2. Test locally: `pnpm dev` in both backend and frontend
3. Verify no console errors
4. Update this README if adding new features

## License

Private project — All rights reserved
