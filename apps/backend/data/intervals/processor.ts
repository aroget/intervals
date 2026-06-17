/**
 * Process intervals with streams to compute running metrics.
 * Extracts time-series data within interval boundaries and computes averages.
 */

import type {
  IntervalsActivityInterval,
  IntervalsActivityStreams,
} from "./client.js";

export interface EnrichedInterval extends IntervalsActivityInterval {
  avg_vertical_oscillation: number | null;
  avg_ground_contact_time: number | null;
  avg_vertical_ratio: number | null;
  decoupling?: number | null; // Activity-level metric, not available per-interval from API
}

/**
 * Convert streams array to a lookup object for easier access
 */
function streamsToLookup(
  streams: IntervalsActivityStreams,
): Record<string, number[]> {
  const lookup: Record<string, number[]> = {};
  for (const stream of streams) {
    lookup[stream.type] = stream.data;
  }
  return lookup;
}

/**
 * Compute average of a numeric array slice, filtering invalid values.
 */
function computeAverage(
  data: number[] | undefined,
  startIndex: number,
  endIndex: number,
): number | null {
  if (!data || data.length === 0) return null;

  // Ensure indices are within bounds
  const start = Math.max(0, startIndex);
  const end = Math.min(data.length, endIndex);

  if (start >= end) return null;

  const slice = data.slice(start, end);
  // Filter out null, NaN, and negative values (negative often means invalid/missing)
  const validValues = slice.filter((v) => v != null && !isNaN(v) && v >= 0);

  if (validValues.length === 0) return null;

  const sum = validValues.reduce((acc, val) => acc + val, 0);
  return sum / validValues.length;
}

/**
 * Enrich intervals with computed metrics from streams.
 * Returns the same intervals with additional fields populated.
 * @param intervals - Array of intervals from the intervals API
 * @param streams - Array of stream data from the streams-ext API (optional, for running only)
 * @param sport - Normalized sport type (e.g., 'run', 'bike', 'swim')
 */
export function enrichIntervalsWithStreams(
  intervals: IntervalsActivityInterval[],
  streams: IntervalsActivityStreams | null,
  sport: string,
): EnrichedInterval[] {
  // Only process streams for running activities
  if (!streams || sport !== "run") {
    return intervals.map((interval) => ({
      ...interval,
      avg_vertical_oscillation: null,
      avg_ground_contact_time: null,
      avg_vertical_ratio: null,
    }));
  }

  // Convert streams array to lookup object
  const lookup = streamsToLookup(streams);

  return intervals.map((interval) => {
    // Note: Intervals.icu uses "Garminverticaloscillation" (lowercase 'v') for Garmin devices
    // Generic devices may use "verticalOscillation" (capital 'O')
    const avgVO = computeAverage(
      lookup.Garminverticaloscillation ?? lookup.verticalOscillation,
      interval.start_index,
      interval.end_index,
    );

    const avgGCT = computeAverage(
      lookup.groundContactTime,
      interval.start_index,
      interval.end_index,
    );

    const avgVR = computeAverage(
      lookup.verticalRatio,
      interval.start_index,
      interval.end_index,
    );

    return {
      ...interval,
      avg_vertical_oscillation: avgVO,
      avg_ground_contact_time: avgGCT,
      avg_vertical_ratio: avgVR,
    };
  });
}

/**
 * Format duration in seconds to human-readable format (e.g., "15m01s" or "8m")
 */
function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs > 0 ? `${mins}m${secs.toString().padStart(2, "0")}s` : `${mins}m`;
}

/**
 * Convert speed (m/s) to pace (min/km)
 */
function speedToPace(speedMS: number): string {
  if (!speedMS || speedMS === 0) return "--:--";
  const secPerKm = 1000 / speedMS;
  const mins = Math.floor(secPerKm / 60);
  const secs = Math.floor(secPerKm % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/**
 * Format an enriched interval as a readable text line.
 * Example (running): "15m pace 6:12 hr 136bpm cad 164 stride 0.98 vo 8.3cm gct 245ms"
 * Example (cycling): "86m speed 25.1km/h hr 121bpm cad 86 power 137w"
 * @param sport - Normalized sport type (e.g., 'run', 'bike', 'swim')
 */
export function formatInterval(
  interval: EnrichedInterval,
  sport: string,
): string {
  const duration = formatDuration(interval.moving_time);
  const hr = interval.average_heartrate
    ? `${Math.round(interval.average_heartrate)}bpm`
    : "--";

  const isRunning = sport === "run";

  let result = `${duration} `;

  if (isRunning) {
    // Running format
    const pace = interval.average_speed
      ? speedToPace(interval.average_speed)
      : "--:--";
    const cadence = interval.RunCadence
      ? Math.round(interval.RunCadence)
      : interval.average_cadence
        ? Math.round(interval.average_cadence * 2)
        : "--";
    const stride = interval.average_stride
      ? interval.average_stride.toFixed(2)
      : "--";

    result += `pace ${pace}, heart rate ${hr} bpm, cadence ${cadence} steps/min, stride length ${stride}m`;

    // Add running metrics if available
    if (interval.avg_vertical_oscillation) {
      result += `, vertical oscillation ${interval.avg_vertical_oscillation.toFixed(1)}cm`;
    }
    if (interval.avg_ground_contact_time) {
      result += `, ground contact time ${Math.round(interval.avg_ground_contact_time)}ms`;
    }
    if (interval.avg_vertical_ratio) {
      result += `, vertical ratio ${interval.avg_vertical_ratio.toFixed(1)}%`;
    }
    if (interval.decoupling != null) {
      result += `, decoupling ${interval.decoupling.toFixed(1)}%`;
    }
  } else {
    // Cycling format (or other non-running)
    const speed = interval.average_speed
      ? `${(interval.average_speed * 3.6).toFixed(1)}km/h`
      : "--";
    const cadence = interval.average_cadence
      ? Math.round(interval.average_cadence)
      : "--";

    result += `speed ${speed}, heart rate ${hr} bpm, cadence ${cadence} rpm`;

    if (interval.average_watts != null && interval.average_watts > 0) {
      result += `, power ${Math.round(interval.average_watts)}w`;

      // Show normalized power if different from average
      if (
        interval.weighted_average_watts != null &&
        interval.weighted_average_watts > 0
      ) {
        result += `, normalized power ${Math.round(interval.weighted_average_watts)}w`;
      }
    }

    if (interval.decoupling != null) {
      result += `, decoupling ${interval.decoupling.toFixed(1)}%`;
    }
  }

  return result;
}

/**
 * Format all intervals as a multi-line summary.
 */
export function formatIntervalsSummary(
  intervals: EnrichedInterval[],
  sport: string,
): string {
  // Filter out very short intervals (< 10 seconds) - usually artifacts
  const meaningfulIntervals = intervals.filter((i) => i.moving_time >= 10);

  if (meaningfulIntervals.length === 0) {
    return "No intervals found";
  }

  // If there's only one interval, it's likely the whole activity (unstructured workout)
  if (meaningfulIntervals.length === 1) {
    return (
      "Unstructured workout:\n" + formatInterval(meaningfulIntervals[0], sport)
    );
  }

  // Multiple intervals - likely a structured workout
  return meaningfulIntervals.map((i) => formatInterval(i, sport)).join("\n");
}
