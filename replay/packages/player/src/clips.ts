import type { Replay } from "@cs2v/replay-format";

/** A stretch of the replay to record from one player's point of view. */
export interface ReplayClip {
  id: number;
  steamid: string;
  /** Index into replay.players, for the name and side. */
  player: number;
  /** The player's side in this round, for colouring. */
  team: number;
  round: number;
  startTick: number;
  endTick: number;
}

/** Postplant records at most this much per clip. */
export const MAX_CLIP_SECONDS = 180;

/**
 * The clip between two marks, kept inside the round the first mark is in: at least a second long and
 * at most MAX_CLIP_SECONDS. The marks can be in either order. Null when the mark isn't in any round.
 */
export function clipBetween(replay: Replay, markTick: number, otherTick: number): { round: number; startTick: number; endTick: number } | null {
  const rate = replay.meta.tickRate;
  const round = replay.rounds.find((r) => markTick >= r.startTick && markTick <= r.lastTick);
  if (!round || round.lastTick - round.startTick < rate) return null;
  const clamp = (t: number) => Math.round(Math.min(round.lastTick, Math.max(round.startTick, t)));
  let startTick = clamp(Math.min(markTick, otherTick));
  let endTick = clamp(Math.max(markTick, otherTick));
  if (endTick - startTick > MAX_CLIP_SECONDS * rate) {
    // Keep the end that was marked first.
    if (otherTick >= markTick) endTick = startTick + MAX_CLIP_SECONDS * rate;
    else startTick = endTick - MAX_CLIP_SECONDS * rate;
  }
  if (endTick - startTick < rate) {
    endTick = Math.min(round.lastTick, startTick + rate);
    startTick = endTick - rate;
  }
  return { round: round.number, startTick, endTick };
}

/**
 * A clip around one moment, padded like Postplant's automatic highlights and kept inside the round
 * the moment is in (at least a second long). Null when the moment isn't in any round.
 */
export function clipAround(replay: Replay, tick: number, beforeSec: number, afterSec: number): { round: number; startTick: number; endTick: number } | null {
  const rate = replay.meta.tickRate;
  const round = replay.rounds.find((r) => tick >= r.startTick && tick <= r.lastTick);
  if (!round || round.lastTick - round.startTick < rate) return null;
  let startTick = Math.round(Math.max(round.startTick, tick - beforeSec * rate));
  let endTick = Math.round(Math.min(round.lastTick, tick + afterSec * rate));
  if (endTick - startTick < rate) {
    endTick = Math.min(round.lastTick, startTick + rate);
    startTick = endTick - rate;
  }
  return { round: round.number, startTick, endTick };
}
