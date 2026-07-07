const ACTION_ITEMS_BLOCK = /\n?ACTION_ITEMS:\s*\n((?:[ \t]*[-*]|\d+\.)\s+.+(?:\n|$))+/i;

/**
 * Strips a trailing `ACTION_ITEMS:` block (up to 3 bullet items) from the
 * model's reply and returns it separately. See buildChatSystemPrompt for the
 * expected format — the model is instructed to include this block only when
 * there's a concrete follow-up worth flagging, never on every reply.
 */
export function extractActionItems(text: string): {
  cleanText: string;
  items: string[];
} {
  const match = text.match(ACTION_ITEMS_BLOCK);
  if (!match) return { cleanText: text, items: [] };

  const items = match[0]
    .split("\n")
    .map((line) => line.replace(/^[ \t]*(?:[-*]|\d+\.)\s+/, "").trim())
    .filter((line) => line && !/^ACTION_ITEMS:/i.test(line))
    .slice(0, 3);

  const cleanText = (
    text.slice(0, match.index) +
    text.slice((match.index ?? 0) + match[0].length)
  ).trim();

  return { cleanText, items };
}

/**
 * Marker for the start of the ACTION_ITEMS block, used by the streaming
 * chunk filter below to hold back text that might be the start of the block
 * until it's confirmed one way or the other.
 */
const MARKER_START = "\nACTION_ITEMS:";

/**
 * Wraps a raw onChunk callback (which may receive text in small incremental
 * deltas during real token streaming, or as one big atomic chunk) so that
 * any trailing ACTION_ITEMS block is never forwarded to the client — it's
 * held back and reported via onActionItems once the stream ends instead.
 *
 * This does its own light buffering (a small trailing window) rather than
 * relying on the marker always arriving in one piece, since the underlying
 * adapter streams real token deltas in its fallback path.
 */
export function createActionItemsChunkFilter(
  onChunk: (text: string) => void,
) {
  let hold = "";
  let suppressing = false;

  function push(delta: string): void {
    if (suppressing) return;
    hold += delta;

    const idx = hold.indexOf(MARKER_START);
    if (idx !== -1) {
      const before = hold.slice(0, idx);
      if (before) onChunk(before);
      suppressing = true;
      hold = "";
      return;
    }

    // Flush everything except a trailing window that could still grow into
    // the marker on the next delta.
    const safeLen = Math.max(0, hold.length - (MARKER_START.length - 1));
    if (safeLen > 0) {
      onChunk(hold.slice(0, safeLen));
      hold = hold.slice(safeLen);
    }
  }

  function flushRemainder(): void {
    if (!suppressing && hold) {
      onChunk(hold);
      hold = "";
    }
  }

  return { push, flushRemainder };
}
