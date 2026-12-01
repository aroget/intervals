import {
  runWithTools,
  runWithToolsStreaming,
  embed,
  chat,
  getVisionModel,
} from "../llm/adapter.js";
import {
  buildChatStaticPrompt,
  buildChatDailyContext,
  buildCrossSessionSystemMessage,
} from "./prompt.js";
import { extractActionItems, createActionItemsChunkFilter } from "./actionItems.js";
import { getThreadContext } from "./contextWindow.js";
import { shouldRefreshThreadSummary, MAX_SUMMARY_MESSAGES } from "./summaryPolicy.js";
import { getWellnessWindow } from "../tools/getWellnessWindow.js";
import { getWorkoutHistory } from "../tools/getWorkoutHistory.js";
import { getActivityIntervals } from "../tools/getActivityIntervals.js";
import { getActivitiesInRange } from "../tools/getActivitiesInRange.js";
import { getBlockHistory } from "../tools/getBlockHistory.js";
import { getAthleteProfile } from "../tools/getAthleteProfile.js";
import { searchMemory } from "../tools/searchMemory.js";
import { saveMemory } from "../tools/saveMemory.js";
import { getCyclePosition_tool } from "../tools/getCyclePosition.js";
import { getDailyAnalyses } from "../tools/getDailyAnalyses.js";
import { getPrescribedWorkouts } from "../tools/getPrescribedWorkouts.js";
import { regenerateWorkout } from "../tools/regenerateWorkout.js";
import { makeConfirmAction } from "../tools/confirmAction.js";
import { getReadinessPrediction } from "../tools/getReadinessPrediction.js";
import { getComplianceFrictions } from "../tools/getComplianceFrictions.js";
import { proposeMilestones } from "../tools/proposeMilestones.js";
import { getGoalProgress } from "../tools/getGoalProgress.js";
import { saveWorkoutReflection } from "../tools/saveWorkoutReflection.js";
import { db } from "../../db/client.js";
import {
  loadProfile,
  loadActivities,
  loadPrescribedWorkouts,
  loadDailyAnalyses,
  loadGoalMilestones,
} from "../../db/loaders.js";
import { evaluateGoalHealth } from "../../data/processors/goalHealth.js";
import type { AgentTool, Message, UserContent } from "../llm/types.js";

/** How many messages in a thread before we summarize and store it. */

export interface ChatAttachment {
  type: "image" | "csv";
  name: string;
  data: string; // data URL for image, raw text for csv
}

/**
 * Describes an image via the vision-capable model and returns plain text.
 * Keeping this as a separate, isolated call means the image never enters
 * the main tool-calling loop as multimodal content — the primary model
 * (LLM_MODEL) always produces the final reply, so formatting/reasoning stay
 * consistent regardless of whether the athlete attached an image.
 */
async function describeImage(
  userMessage: string,
  attachment: ChatAttachment,
): Promise<string> {
  return chat(
    [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `Describe this image factually and in detail, focusing on anything relevant to endurance training or coaching (workout screenshots, metrics, injuries, terrain, gear, food, etc). Do not give opinions or advice. Athlete's message for context: "${userMessage || "(none)"}"`,
          },
          { type: "image_url", image_url: { url: attachment.data } },
        ],
      },
    ],
    { model: getVisionModel(), temperature: 0.2 },
  );
}

/**
 * Builds the outgoing user message content and the sanitized text persisted
 * to chat history. Attachments are ephemeral — the raw dump/base64 is used
 * for this one call only; history keeps a lightweight marker instead.
 */
async function buildUserContent(
  userMessage: string,
  attachment?: ChatAttachment,
): Promise<{ content: UserContent; persistedText: string }> {
  if (!attachment) {
    return { content: userMessage, persistedText: userMessage };
  }

  const persistedText = `${userMessage}\n[Attached ${attachment.type}: ${attachment.name}]`;

  if (attachment.type === "csv") {
    const content = `${userMessage}\n\nAttached file: ${attachment.name}\n\`\`\`csv\n${attachment.data}\n\`\`\``;
    return { content, persistedText };
  }

  const description = await describeImage(userMessage, attachment);
  const content = `${userMessage}\n\nAttached image (${attachment.name}) — description: ${description}`;
  return { content, persistedText };
}

/**
 * Fetches recent cross-session context to inject into the system prompt:
 * - Last 5 daily analyses (for recovery trend awareness)
 * - Top 3 semantically relevant memories for the current message
 */
async function buildCrossSessionContext(
  athleteId: string,
  userMessage: string,
): Promise<string> {
  const [analysesResult, memoriesResult] = await Promise.allSettled([
    loadDailyAnalyses(athleteId, { limit: 5 }),
    (async () => {
      const embedding = await embed(userMessage);
      return db.rpc("match_memories", {
        p_athlete_id: athleteId,
        p_embedding: embedding,
        p_limit: 3,
      });
    })(),
  ]);

  const lines: string[] = [];

  if (analysesResult.status === "fulfilled" && analysesResult.value.length) {
    lines.push("Recent recovery analyses:");
    for (const row of analysesResult.value) {
      const tq = row.trainingQuality as {
        score?: number;
        label?: string;
        trend?: string;
      } | null;
      const tqStr =
        tq?.score != null
          ? ` | TQS ${tq.score}/100 (${tq.label}, ${tq.trend})`
          : "";
      lines.push(
        `  ${row.analysisDate}: readiness ${row.readinessScore}/100 (${row.agentOutput?.readiness}) — HRV ${row.hrvTrend}${tqStr}`,
      );
    }
  }

  if (
    memoriesResult.status === "fulfilled" &&
    memoriesResult.value.data?.length
  ) {
    lines.push("\nRelevant past notes:");
    for (const row of memoriesResult.value.data as Record<string, unknown>[]) {
      lines.push(`  [${row.memory_type}] ${row.content}`);
    }
  }

  return lines.join("\n");
}

/**
 * Pre-fetches the current week plan and recent activities to inject directly
 * into the system prompt, saving 2 guaranteed tool-call round trips on every
 * message.
 */
async function buildScheduleContext(athleteId: string): Promise<string> {
  const today = new Date().toISOString().slice(0, 10);
  const in7 = new Date();
  in7.setDate(in7.getDate() + 7);
  const in7Str = in7.toISOString().slice(0, 10);

  const since14 = new Date();
  since14.setDate(since14.getDate() - 14);
  const since14Str = since14.toISOString().slice(0, 10);

  const [prescribedRes, activitiesRes] = await Promise.allSettled([
    loadPrescribedWorkouts(athleteId, { from: today, to: in7Str }),
    db
      .from("activities")
      .select(
        "activity_date, sport, name, duration_secs, tss, rpe, athlete_comments",
      )
      .eq("athlete_id", athleteId)
      .gte("activity_date", since14Str)
      .order("activity_date", { ascending: false })
      .limit(14),
  ]);

  const lines: string[] = [];

  if (prescribedRes.status === "fulfilled" && prescribedRes.value.length) {
    lines.push("PRESCRIBED WORKOUTS (next 7 days):");
    for (const w of prescribedRes.value) {
      const isToday = w.workoutDate === today;
      lines.push(
        `  ${w.workoutDate}${isToday ? " [TODAY]" : ""}: ${w.durationMin}min ${w.sport} (${w.intensity})`,
      );
      if (w.structure) {
        lines.push(`    Structure:\n${w.structure.split("\n").map((l) => `      ${l}`).join("\n")}`);
      }
      if (w.rationale) {
        lines.push(`    Rationale: ${w.rationale}`);
      }
    }
    lines.push(
      "  NOTE: The structure/rationale above (especially for [TODAY]) is the Coach Agent's already-generated, already-shown-to-the-athlete plan. Do not invent a different structure or intervals when discussing this session — reference and explain THIS plan. Only propose a change via regenerateWorkout if the athlete asks for or clearly needs an adjustment.",
    );
  }

  if (
    activitiesRes.status === "fulfilled" &&
    activitiesRes.value.data?.length
  ) {
    lines.push("\nRECENT ACTIVITIES (last 14 days):");
    for (const a of activitiesRes.value.data as Record<string, unknown>[]) {
      const dur = a.duration_secs
        ? `${Math.round((a.duration_secs as number) / 60)}min`
        : "";
      const tss = a.tss ? ` TSS ${a.tss}` : "";
      const rpe = a.rpe ? ` RPE ${a.rpe}` : "";
      lines.push(
        `  ${a.activity_date}: ${a.sport}${a.name ? ` "${a.name}"` : ""} ${dur}${tss}${rpe}`,
      );
    }
  }

  return lines.join("\n");
}

/**
 * Pre-fetches active goal milestones and their system-computed progress to
 * inject directly into the system prompt, mirroring buildScheduleContext.
 * Never lets the model see or author raw checkpoint/baseline numbers itself —
 * they're always pre-resolved here via evaluateGoalHealth.
 */
async function buildGoalContext(athleteId: string): Promise<string> {
  try {
    const [profile, activities, milestones] = await Promise.all([
      loadProfile(athleteId),
      loadActivities(athleteId, 90),
      loadGoalMilestones(athleteId, { excludeStatus: "superseded" }),
    ]);

    if (!milestones.length) return "";

    const today = new Date().toISOString().slice(0, 10);
    const { progress, issues } = evaluateGoalHealth(
      profile,
      milestones,
      activities,
      today,
    );

    const lines: string[] = ["GOAL MILESTONES:"];
    for (const m of milestones) {
      const p = progress.find((p) => p.milestoneId === m.id);
      lines.push(
        `  ${m.description} (${m.metricKey}): ${m.status}${p ? ` — ${p.status}, current ${p.currentValue}, expected ${p.expectedValue}` : ""}, target ${m.targetValue} by ${m.targetDate}`,
      );
    }
    if (issues.length) {
      lines.push("  Issues: " + issues.map((i) => `[${i.type}] ${i.description}`).join(" "));
    }
    return lines.join("\n");
  } catch (err) {
    console.warn("[chat] buildGoalContext failed (non-fatal):", err);
    return "";
  }
}

/**
 * Flags the single most recent completed key session (last ~6 days) with
 * no athlete-provided reflection_note yet, so the model can naturally ask
 * about it (see SESSION REFLECTIONS in prompt.ts). Deliberately surfaces
 * only the most recent one, not a backlog of every unreflected session —
 * this is a nudge, not the only capture path; saveWorkoutReflection also
 * fires if the athlete brings up how a session went unprompted.
 */
async function buildUnreflectedSessionContext(
  athleteId: string,
): Promise<string> {
  try {
    const since = new Date();
    since.setDate(since.getDate() - 6);
    const sinceStr = since.toISOString().slice(0, 10);

    const [activities, prescriptions] = await Promise.all([
      loadActivities(athleteId, 6),
      loadPrescribedWorkouts(athleteId, { from: sinceStr }),
    ]);

    const mostRecent = activities
      .filter((a) => a.reflectionNote == null)
      .map((a) => ({
        activity: a,
        prescription: prescriptions.find(
          (p) => p.workoutDate === a.activityDate,
        ),
      }))
      .filter((c) => c.prescription?.sessionType === "key")
      .sort((a, b) =>
        a.activity.activityDate < b.activity.activityDate ? 1 : -1,
      )[0];

    if (!mostRecent) return "";

    const { activity, prescription } = mostRecent;
    return `UNREFLECTED KEY SESSION:
  ${activity.activityDate}: ${activity.sport} — ${prescription?.durationMin ?? "?"}min, ${prescription?.energySystem ?? prescription?.intensity ?? "key"} session. Execution: ${activity.executionTag ?? "not yet analyzed"}.
  No reflection captured from the athlete yet — see SESSION REFLECTIONS above for how to handle this.`;
  } catch (err) {
    console.warn(
      "[chat] buildUnreflectedSessionContext failed (non-fatal):",
      err,
    );
    return "";
  }
}

/**
 * Summarizes a thread that has grown long and stores it in agent_memories
 * so future sessions can find it via semantic search.
 */
async function summarizeThreadIfNeeded(
  threadId: string,
  athleteId: string,
  messageCount: number,
): Promise<void> {
  // PostgREST jsonb containment (.contains) — the previous `.eq("metadata->>'thread_id'", …)`
  // quoted key was invalid, so the "already summarised" check never matched.
  const { data: existing } = await db
    .from("agent_memories")
    .select("id, metadata")
    .eq("athlete_id", athleteId)
    .eq("memory_type", "chat_summary")
    .contains("metadata", { thread_id: threadId })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const lastCount = existing
    ? ((existing.metadata as { message_count?: number } | null)?.message_count ?? 0)
    : null;
  if (!shouldRefreshThreadSummary(messageCount, lastCount)) return;

  const { data: recent } = await db
    .from("chat_messages")
    .select("role, content")
    .eq("thread_id", threadId)
    .order("created_at", { ascending: false })
    .limit(MAX_SUMMARY_MESSAGES);
  const messages = (recent ?? []).slice().reverse();
  if (!messages.length) return;

  const transcript = (messages as { role: string; content: string }[])
    .map((m) => `${m.role === "user" ? "Athlete" : "Coach"}: ${m.content}`)
    .join("\n");

  const summary = await chat(
    [
      {
        role: "system",
        content:
          "You summarize coaching conversations. Extract key facts: what the athlete reported, what the coach advised, any decisions made, notable trends discussed. Be concise (3-6 sentences). Output plain text only.",
      },
      { role: "user", content: `Summarize this coaching conversation:\n\n${transcript}` },
    ],
    { temperature: 0.2 },
  );

  const embedding = await embed(summary);
  const metadata = { thread_id: threadId, message_count: messageCount };
  if (existing) {
    await db.from("agent_memories").update({ content: summary, embedding, metadata }).eq("id", existing.id);
  } else {
    await db.from("agent_memories").insert({
      athlete_id: athleteId,
      memory_type: "chat_summary",
      content: summary,
      embedding,
      metadata,
    });
  }
}

/**
 * Chat Agent — conversational coach with tool access.
 * - Maintains per-thread message history
 * - Injects cross-session context (recent analyses + relevant past memories)
 * - Auto-summarizes long threads into semantic memory
 *
 * Called by: api/routes/chat.ts (POST /chat, both the buffered runChatAgent
 * and streaming runChatAgentStreaming variants).
 * Calls: the ~17 agents/tools/*.ts tools bound in `tools` below (each
 * scoped to one athleteId via bindAthleteId), plus its own context builders
 * (buildCrossSessionContext, buildScheduleContext, buildGoalContext).
 * Reads: chat_messages, chat_threads, daily_analyses, prescribed_workouts,
 *        goal_milestones, agent_memories (direct + semantic via match_memories),
 *        athlete_profiles/activities (via loadProfile/loadActivities).
 * Writes: chat_messages, chat_threads.updated_at, agent_memories
 *         (saveMemory tool + thread-summary-on-length auto-save).
 *
 * NOTE: unlike coach/agent.ts and recovery/agent.ts, this is the only agent
 * that reads agent_memories directly — daily.ts's Coach Agent run never
 * sees anything stored here.
 */
export async function runChatAgent(params: {
  athleteId: string;
  athleteName: string;
  athleteGoals: string;
  coachingNotes?: string | null;
  threadId: string;
  userMessage: string;
  attachment?: ChatAttachment;
}): Promise<string> {
  const {
    athleteId,
    athleteName,
    athleteGoals,
    coachingNotes,
    threadId,
    userMessage,
    attachment,
  } = params;
  const turnStartedAt = new Date();

  // Load bounded thread context (recent window + rolling summary, see
  // contextWindow.ts) + cross-session context + schedule context in parallel
  const [
    threadContext,
    crossSessionContext,
    scheduleContext,
    goalContext,
    unreflectedSessionContext,
  ] = await Promise.all([
    getThreadContext(threadId),
    buildCrossSessionContext(athleteId, userMessage),
    buildScheduleContext(athleteId),
    buildGoalContext(athleteId),
    buildUnreflectedSessionContext(athleteId),
  ]);

  // Ordered most-stable-first, most-volatile-last: everything up through
  // recentMessages stays a byte-identical, cacheable prefix across every
  // turn within the same day (until the next fold shifts recentMessages,
  // or daily.ts's next run changes scheduleContext/goalContext) — only
  // crossSessionContext (semantic search on THIS message) and the new
  // user turn are guaranteed fresh every single call. See prompt.ts and
  // contextWindow.ts headers for why this ordering matters here
  // specifically (OpenRouter → DeepSeek auto-caches a repeated prefix).
  const messages: Message[] = [
    {
      role: "system",
      content: buildChatStaticPrompt(athleteName, athleteGoals, coachingNotes ?? null),
    },
    {
      role: "system",
      content: buildChatDailyContext(
        scheduleContext,
        goalContext,
        unreflectedSessionContext,
      ),
    },
  ];
  if (threadContext.rollingSummary) {
    messages.push({
      role: "system",
      content: `EARLIER IN THIS CONVERSATION (summarized as it grew, so this doesn't re-send the entire history every turn):\n${threadContext.rollingSummary}`,
    });
  }
  messages.push(
    ...threadContext.recentMessages.map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    })),
    {
      role: "system",
      content: buildCrossSessionSystemMessage(crossSessionContext),
    },
  );

  const { content: userContent, persistedText } = await buildUserContent(
    userMessage,
    attachment,
  );
  messages.push({ role: "user", content: userContent });

  const tools = [
    bindAthleteId(getWellnessWindow, athleteId),
    bindAthleteId(getWorkoutHistory, athleteId),
    bindAthleteId(getActivityIntervals, athleteId),
    bindAthleteId(getActivitiesInRange, athleteId),
    bindAthleteId(getBlockHistory, athleteId),
    bindAthleteId(getAthleteProfile, athleteId),
    bindAthleteId(searchMemory, athleteId),
    bindAthleteId(saveMemory, athleteId),
    bindAthleteId(getCyclePosition_tool, athleteId),
    bindAthleteId(getDailyAnalyses, athleteId),
    bindAthleteId(getPrescribedWorkouts, athleteId),
    bindAthleteId(regenerateWorkout, athleteId),
    bindAthleteId(makeConfirmAction(turnStartedAt), athleteId),
    bindAthleteId(getReadinessPrediction, athleteId),
    bindAthleteId(getComplianceFrictions, athleteId),
    bindAthleteId(proposeMilestones, athleteId),
    bindAthleteId(getGoalProgress, athleteId),
    bindAthleteId(saveWorkoutReflection, athleteId),
  ] as AgentTool[];

  const rawReply = await runWithTools(messages, tools, { temperature: 0.6 });
  const { cleanText: reply } = extractActionItems(rawReply);

  // Persist both turns
  await db.from("chat_messages").insert([
    { thread_id: threadId, role: "user", content: persistedText },
    { thread_id: threadId, role: "assistant", content: reply },
  ]);

  await db
    .from("chat_threads")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", threadId);

  // Summarize thread if it's grown long (fire-and-forget)
  const messageCount = threadContext.totalMessageCount + 2;
  summarizeThreadIfNeeded(threadId, athleteId, messageCount).catch(
    console.error,
  );

  return reply;
}

/**
 * Streaming variant — identical to runChatAgent but streams the final
 * generation token-by-token via `onChunk`. Returns the full reply string.
 * Use this from the API route to pipe SSE to the client.
 */
export async function runChatAgentStreaming(
  params: {
    athleteId: string;
    athleteName: string;
    athleteGoals: string;
    coachingNotes?: string | null;
    threadId: string;
    userMessage: string;
    attachment?: ChatAttachment;
  },
  onChunk: (text: string) => void,
  onStatus: (text: string) => void = () => {},
  onActionItems: (items: string[]) => void = () => {},
): Promise<string> {
  const {
    athleteId,
    athleteName,
    athleteGoals,
    coachingNotes,
    threadId,
    userMessage,
    attachment,
  } = params;
  const turnStartedAt = new Date();

  const [
    threadContext,
    crossSessionContext,
    scheduleContext,
    goalContext,
    unreflectedSessionContext,
  ] = await Promise.all([
    getThreadContext(threadId),
    buildCrossSessionContext(athleteId, userMessage),
    buildScheduleContext(athleteId),
    buildGoalContext(athleteId),
    buildUnreflectedSessionContext(athleteId),
  ]);

  // See runChatAgent above for why the ordering here matters (most-stable
  // first, most-volatile last — OpenRouter → DeepSeek auto-caches a
  // repeated prefix, but only while it's actually unchanged call to call).
  const messages: Message[] = [
    {
      role: "system",
      content: buildChatStaticPrompt(athleteName, athleteGoals, coachingNotes ?? null),
    },
    {
      role: "system",
      content: buildChatDailyContext(
        scheduleContext,
        goalContext,
        unreflectedSessionContext,
      ),
    },
  ];
  if (threadContext.rollingSummary) {
    messages.push({
      role: "system",
      content: `EARLIER IN THIS CONVERSATION (summarized as it grew, so this doesn't re-send the entire history every turn):\n${threadContext.rollingSummary}`,
    });
  }
  messages.push(
    ...threadContext.recentMessages.map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    })),
    {
      role: "system",
      content: buildCrossSessionSystemMessage(crossSessionContext),
    },
  );

  const { content: userContent, persistedText } = await buildUserContent(
    userMessage,
    attachment,
  );
  messages.push({ role: "user", content: userContent });

  const tools = [
    bindAthleteId(getWellnessWindow, athleteId),
    bindAthleteId(getWorkoutHistory, athleteId),
    bindAthleteId(getActivityIntervals, athleteId),
    bindAthleteId(getActivitiesInRange, athleteId),
    bindAthleteId(getBlockHistory, athleteId),
    bindAthleteId(getAthleteProfile, athleteId),
    bindAthleteId(searchMemory, athleteId),
    bindAthleteId(saveMemory, athleteId),
    bindAthleteId(getCyclePosition_tool, athleteId),
    bindAthleteId(getDailyAnalyses, athleteId),
    bindAthleteId(getPrescribedWorkouts, athleteId),
    bindAthleteId(regenerateWorkout, athleteId),
    bindAthleteId(makeConfirmAction(turnStartedAt), athleteId),
    bindAthleteId(getReadinessPrediction, athleteId),
    bindAthleteId(getComplianceFrictions, athleteId),
    bindAthleteId(proposeMilestones, athleteId),
    bindAthleteId(getGoalProgress, athleteId),
    bindAthleteId(saveWorkoutReflection, athleteId),
  ] as AgentTool[];

  // The adapter may deliver the final generation as one atomic chunk (the
  // common path) or as real token-by-token deltas (its MAX_TOOL_ROUNDS
  // fallback path) — this filter handles both, holding back anything that
  // might be the start of a trailing ACTION_ITEMS block until it's either
  // confirmed (and suppressed entirely) or the stream ends without it.
  const chunkFilter = createActionItemsChunkFilter(onChunk);

  const rawReply = await runWithToolsStreaming(
    messages,
    tools,
    chunkFilter.push,
    onStatus,
    {
      temperature: 0.6,
    },
  );
  chunkFilter.flushRemainder();

  const { cleanText: reply, items } = extractActionItems(rawReply);
  if (items.length) onActionItems(items);

  await db.from("chat_messages").insert([
    { thread_id: threadId, role: "user", content: persistedText },
    { thread_id: threadId, role: "assistant", content: reply },
  ]);

  await db
    .from("chat_threads")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", threadId);

  const messageCount = threadContext.totalMessageCount + 2;
  summarizeThreadIfNeeded(threadId, athleteId, messageCount).catch(
    console.error,
  );

  return reply;
}

function bindAthleteId<T extends Record<string, unknown>, R>(
  tool: {
    name: string;
    description: string;
    parametersJsonSchema: Record<string, unknown>;
    execute: (p: T) => Promise<R>;
  },
  athleteId: string,
) {
  // Strip athleteId from the schema — it's pre-filled and the LLM shouldn't see it
  const { properties, required, ...rest } = tool.parametersJsonSchema as {
    properties?: Record<string, unknown>;
    required?: string[];
    [k: string]: unknown;
  };
  const { athleteId: _removed, ...publicProperties } = properties ?? {};
  const publicRequired = (required ?? []).filter((k) => k !== "athleteId");

  return {
    ...tool,
    parametersJsonSchema: {
      ...rest,
      properties: publicProperties,
      ...(publicRequired.length ? { required: publicRequired } : {}),
    },
    execute: (params: Omit<T, "athleteId">) =>
      tool.execute({ ...params, athleteId } as unknown as T),
  };
}
