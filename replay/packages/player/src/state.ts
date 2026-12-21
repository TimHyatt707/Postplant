import {
  framesAt,
  roundIndexAt,
  type BombEvent,
  type KillEvent,
  type PlayerFrame,
  type Replay,
  type Round,
} from "@cs2v/replay-format";

export type BombState =
  | { kind: "carried"; player: number }
  | { kind: "dropped" | "planted" | "defused" | "exploded"; pos: [number, number, number]; tick: number }
  | null;

export interface ViewState {
  tick: number;
  roundIndex: number;
  round: Round;
  frames: PlayerFrame[];
  bomb: BombState;
  /** Kills in this round up to now. */
  kills: KillEvent[];
  /** Players currently blind: remaining seconds and the flash's full duration. */
  blind: Map<number, { remaining: number; duration: number }>;
}

export function viewStateAt(replay: Replay, tick: number): ViewState {
  const roundIndex = roundIndexAt(replay, tick);
  const round = replay.rounds[roundIndex];
  const frames = framesAt(replay, round, tick);
  const kills: KillEvent[] = [];
  const blind = new Map<number, { remaining: number; duration: number }>();
  const rate = replay.meta.tickRate;
  let bomb: BombState = null;
  for (const e of round.events) {
    if (e.tick > tick) break;
    if (e.type === "kill") kills.push(e);
    else if (e.type === "bomb") bomb = applyBomb(bomb, e);
    else if (e.type === "blind") {
      const remaining = e.duration - (tick - e.tick) / rate;
      if (remaining > 0) blind.set(e.victim, { remaining, duration: e.duration });
      else blind.delete(e.victim);
    }
  }
  return { tick, roundIndex, round, frames, bomb, kills, blind };
}

function applyBomb(prev: BombState, e: BombEvent): BombState {
  switch (e.action) {
    case "pickup":
      return { kind: "carried", player: e.player };
    case "drop":
    case "plant":
    case "defuse":
    case "explode": {
      const kind = e.action === "drop" ? "dropped" : e.action === "plant" ? "planted" : e.action === "defuse" ? "defused" : "exploded";
      const pos = e.pos ?? (prev && "pos" in prev ? prev.pos : null);
      return pos ? { kind, pos, tick: e.tick } : prev;
    }
  }
}

export const ROUND_SECONDS = 115;
export const BOMB_SECONDS = 40;

/** Clock text for the top bar: freeze time, round time, or bomb timer. */
export function roundClock(replay: Replay, s: ViewState): { label: string; text: string; urgent: boolean } {
  const rate = replay.meta.tickRate;
  const { round, tick, bomb } = s;
  if (round.endTick >= 0 && tick >= round.endTick) return { label: "Round over", text: "", urgent: false };
  if (tick < round.freezeEndTick) return { label: "Freeze time", text: fmt((round.freezeEndTick - tick) / rate), urgent: false };
  if (bomb?.kind === "planted") {
    const left = BOMB_SECONDS - (tick - bomb.tick) / rate;
    return { label: "Bomb", text: fmt(Math.max(0, left)), urgent: true };
  }
  return { label: "", text: fmt(Math.max(0, ROUND_SECONDS - (tick - round.freezeEndTick) / rate)), urgent: false };
}

/** Seconds since the round went live (freeze time ended); negative during freeze time. */
export function sinceLive(replay: Replay, round: Round, tick: number): number {
  return (tick - round.freezeEndTick) / replay.meta.tickRate;
}

/** "0:23" after the round is live, "−0:05" during freeze time. Counts whole seconds up. */
export function fmtLive(seconds: number): string {
  const neg = seconds < 0;
  const s = Math.floor(Math.abs(seconds));
  return `${neg ? "−" : ""}${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function fmt(seconds: number): string {
  const s = Math.ceil(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
