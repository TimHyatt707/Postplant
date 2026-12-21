import { TEAM_CT, TEAM_T, type Replay, type Round } from "@cs2v/replay-format";

export interface PlayerStats {
  kills: number;
  deaths: number;
  assists: number;
  headshots: number;
  damage: number;
  utilityDamage: number;
  enemiesFlashed: number;
  blindSeconds: number;
  flashAssists: number;
  rounds: number;
}

const empty = (): PlayerStats => ({ kills: 0, deaths: 0, assists: 0, headshots: 0, damage: 0, utilityDamage: 0, enemiesFlashed: 0, blindSeconds: 0, flashAssists: 0, rounds: 0 });
const UTILITY = /hegrenade|inferno|molotov|incgrenade/;

/** Team of a player at a tick within a round, from the sampled tracks. */
export function teamAt(replay: Replay, round: Round, player: number, tick: number): number {
  if (player < 0) return 0;
  const t = round.tracks;
  const P = replay.players.length;
  const s = Math.max(0, Math.min(t.sampleCount - 1, Math.floor((tick - t.firstTick) / replay.meta.sampleStride)));
  return t.team[s * P + player];
}

/** Adds one round's events (up to `tick`) to `acc`. */
function addRound(replay: Replay, round: Round, tick: number, acc: PlayerStats[]) {
  const hp = new Map<number, number>();
  const played = new Set<number>();
  const P = replay.players.length;
  for (let p = 0; p < P; p++) {
    const tm = round.tracks.team[p];
    if (tm === TEAM_T || tm === TEAM_CT) played.add(p);
  }
  for (const e of round.events) {
    if (e.tick > tick) break;
    const enemy = (a: number, v: number) => a >= 0 && v >= 0 && a !== v && teamAt(replay, round, a, e.tick) !== teamAt(replay, round, v, e.tick);
    if (e.type === "kill") {
      if (e.victim >= 0) acc[e.victim].deaths++;
      if (enemy(e.attacker, e.victim)) {
        acc[e.attacker].kills++;
        if (e.headshot) acc[e.attacker].headshots++;
      }
      if (e.assister >= 0 && enemy(e.assister, e.victim)) {
        acc[e.assister].assists++;
        if (e.flashAssist) acc[e.assister].flashAssists++;
      }
    } else if (e.type === "hurt") {
      const before = hp.get(e.victim) ?? 100;
      const real = Math.max(0, Math.min(e.damage, before - e.healthAfter));
      hp.set(e.victim, e.healthAfter);
      if (enemy(e.attacker, e.victim)) {
        acc[e.attacker].damage += real;
        if (UTILITY.test(e.weapon)) acc[e.attacker].utilityDamage += real;
      }
    } else if (e.type === "blind") {
      if (enemy(e.attacker, e.victim) && e.duration > 0.7) {
        acc[e.attacker].enemiesFlashed++;
        acc[e.attacker].blindSeconds += e.duration;
      }
    }
  }
  if (tick >= (round.endTick >= 0 ? round.endTick : round.lastTick)) for (const p of played) acc[p].rounds++;
}

const cache = new WeakMap<Replay, PlayerStats[][]>();

/** Match stats from the start up to `tick` in round `roundIndex`. Finished rounds are cached. */
export function statsUpTo(replay: Replay, roundIndex: number, tick: number): PlayerStats[] {
  let prefix = cache.get(replay);
  if (!prefix) {
    // prefix[i] = totals after rounds 0..i-1
    prefix = [replay.players.map(empty)];
    for (const r of replay.rounds) {
      const acc = prefix[prefix.length - 1].map((s) => ({ ...s }));
      addRound(replay, r, Infinity, acc);
      prefix.push(acc);
    }
    cache.set(replay, prefix);
  }
  const acc = prefix[roundIndex].map((s) => ({ ...s }));
  addRound(replay, replay.rounds[roundIndex], tick, acc);
  return acc;
}

/** Per-player flash numbers for the current round only. */
export function roundFlashStats(replay: Replay, round: Round, tick: number) {
  const out = new Map<number, { flashed: number; seconds: number }>();
  for (const e of round.events) {
    if (e.tick > tick) break;
    if (e.type !== "blind" || e.attacker < 0 || e.attacker === e.victim || e.duration <= 0.7) continue;
    if (teamAt(replay, round, e.attacker, e.tick) === teamAt(replay, round, e.victim, e.tick)) continue;
    const s = out.get(e.attacker) ?? { flashed: 0, seconds: 0 };
    s.flashed++;
    s.seconds += e.duration;
    out.set(e.attacker, s);
  }
  return out;
}
