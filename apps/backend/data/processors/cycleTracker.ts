const DAYS_OF_WEEK = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const BLOCK_DAYS = 28;

function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface CyclePosition {
  weekNumber: 1 | 2 | 3 | 4;
  weekType: "build" | "peak" | "recovery" | "base";
  dayOfCycle: number; // 1–28
  daysRemainingInWeek: number;
  isRecoveryWeek: boolean;
}

/**
 * Determines where "today" falls within a 4-week training block.
 * Week 1–3 = load weeks (build/peak). Week 4 = recovery.
 *
 * @param cycleStartDate - ISO date string of the block's first day
 * @param today          - ISO date string of the target day (default: today)
 */
export function getCyclePosition(
  cycleStartDate: string,
  today: string = new Date().toISOString().slice(0, 10),
): CyclePosition {
  const start = new Date(cycleStartDate);
  const target = new Date(today);
  const dayOfCycle =
    Math.floor((target.getTime() - start.getTime()) / 86_400_000) + 1;
  // Wrap into current 28-day block
  const positionInBlock = ((dayOfCycle - 1) % 28) + 1;
  const weekNumber = Math.ceil(positionInBlock / 7) as 1 | 2 | 3 | 4;

  const weekTypeMap: Record<
    1 | 2 | 3 | 4,
    "build" | "peak" | "recovery" | "base"
  > = {
    1: "base",
    2: "build",
    3: "peak",
    4: "recovery",
  };

  const isRecoveryWeek = weekNumber === 4;
  const daysRemainingInWeek = 7 - ((positionInBlock - 1) % 7);

  return {
    weekNumber,
    weekType: weekTypeMap[weekNumber],
    dayOfCycle: positionInBlock,
    daysRemainingInWeek,
    isRecoveryWeek,
  };
}

/**
 * Returns the lowercase day-of-week name for an ISO date string.
 */
export function getDayOfWeek(isoDate: string): string {
  // Parse as UTC midnight and read the UTC weekday: independent of the runtime timezone.
  return DAYS_OF_WEEK[new Date(isoDate.slice(0, 10) + "T00:00:00Z").getUTCDay()];
}

/**
 * Computes the [start, end] (inclusive, YYYY-MM-DD) of the 28-day block that
 * `refDate` currently falls in, given the athlete's `cycleStartDate`, plus
 * that block's 1-indexed number since `cycleStartDate`.
 */
export function computeCurrentBlockBounds(
  cycleStartDate: string,
  refDate: string,
): { blockStart: string; blockEnd: string; blockNumber: number } {
  const start = new Date(cycleStartDate + "T00:00:00Z");
  const target = new Date(refDate + "T00:00:00Z");
  const daysSinceStart = Math.floor(
    (target.getTime() - start.getTime()) / MS_PER_DAY,
  );
  const blockNumber = Math.floor(daysSinceStart / BLOCK_DAYS);
  const blockStart = addDays(cycleStartDate, blockNumber * BLOCK_DAYS);
  const blockEnd = addDays(blockStart, BLOCK_DAYS - 1);
  return { blockStart, blockEnd, blockNumber };
}

/**
 * Enumerates every 28-day block whose range intersects [fromDate, toDate],
 * given the athlete's `cycleStartDate`. Used to build a deterministic
 * checkpoint per block between a milestone's baseline and target dates.
 */
export function enumerateBlocksBetween(
  cycleStartDate: string,
  fromDate: string,
  toDate: string,
): { blockNumber: number; blockStart: string; blockEnd: string }[] {
  const { blockNumber: firstBlockNumber } = computeCurrentBlockBounds(
    cycleStartDate,
    fromDate,
  );
  const { blockNumber: lastBlockNumber } = computeCurrentBlockBounds(
    cycleStartDate,
    toDate,
  );

  const blocks: { blockNumber: number; blockStart: string; blockEnd: string }[] =
    [];
  for (let n = firstBlockNumber; n <= lastBlockNumber; n++) {
    const blockStart = addDays(cycleStartDate, n * BLOCK_DAYS);
    const blockEnd = addDays(blockStart, BLOCK_DAYS - 1);
    blocks.push({ blockNumber: n, blockStart, blockEnd });
  }
  return blocks;
}

/**
 * The 7-day cycle week (not calendar week) containing `date`, plus its 1–4 number.
 * Weeks start on the weekday of `cycleStartDate`.
 */
export function cycleWeekBounds(
  cycleStartDate: string,
  date: string,
): { weekStart: string; weekEnd: string; weekNumber: 1 | 2 | 3 | 4 } {
  const { blockStart } = computeCurrentBlockBounds(cycleStartDate, date);
  // Floor-based from blockStart so dates before cycleStartDate stay in 1..4.
  const daysSinceBlockStart = Math.round(
    (new Date(date + "T00:00:00Z").getTime() -
      new Date(blockStart + "T00:00:00Z").getTime()) /
      MS_PER_DAY,
  );
  const weekNumber = (Math.floor(daysSinceBlockStart / 7) + 1) as 1 | 2 | 3 | 4;
  const weekStart = addDays(blockStart, (weekNumber - 1) * 7);
  return { weekStart, weekEnd: addDays(weekStart, 6), weekNumber };
}
