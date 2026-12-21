import type { Replay, Round, RoundTracks } from "./types";

/** Interpolated state of one player at a fractional tick. */
export interface PlayerFrame {
  index: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  health: number;
  armor: number;
  money: number;
  weapon: number;
  team: number;
  flags: number;
  flash: number;
  /** Index into `Replay.inventories`; 0 when empty or not recorded. */
  inventory: number;
  /** Equipment value in dollars; 0 when not recorded. */
  value: number;
}

/** Index of the round containing `tick` (the last round whose start is <= tick). */
export function roundIndexAt(replay: Replay, tick: number): number {
  const rounds = replay.rounds;
  let lo = 0;
  let hi = rounds.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rounds[mid].startTick <= tick) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Player states at `tick`, interpolating position and turning yaw along the shortest way.
 * Discrete fields (health, weapon, flags...) come from the earlier sample.
 */
export function framesAt(replay: Replay, round: Round, tick: number, stride = replay.meta.sampleStride): PlayerFrame[] {
  const t: RoundTracks = round.tracks;
  const P = replay.players.length;
  const f = Math.max(0, Math.min(t.sampleCount - 1, (tick - t.firstTick) / stride));
  const s0 = Math.floor(f);
  const s1 = Math.min(t.sampleCount - 1, s0 + 1);
  const a = f - s0;
  const out: PlayerFrame[] = [];
  for (let p = 0; p < P; p++) {
    const i0 = s0 * P + p;
    const i1 = s1 * P + p;
    if (t.team[i0] === 0) continue;
    // Don't slide across a respawn / teleport: snap if the jump is huge.
    const jump = Math.abs(t.x[i1] - t.x[i0]) + Math.abs(t.y[i1] - t.y[i0]);
    const k = jump > 400 ? 0 : a;
    out.push({
      index: p,
      x: t.x[i0] + (t.x[i1] - t.x[i0]) * k,
      y: t.y[i0] + (t.y[i1] - t.y[i0]) * k,
      z: t.z[i0] + (t.z[i1] - t.z[i0]) * k,
      yaw: lerpAngle(t.yaw[i0], t.yaw[i1], k),
      health: t.health[i0],
      armor: t.armor[i0],
      money: t.money[i0],
      weapon: t.weapon[i0],
      team: t.team[i0],
      flags: t.flags[i0],
      flash: t.flash[i0],
      inventory: t.inventory?.[i0] ?? 0,
      value: t.value?.[i0] ?? 0,
    });
  }
  return out;
}

export function lerpAngle(a: number, b: number, k: number): number {
  let d = ((b - a + 540) % 360) - 180;
  return a + d * k;
}
