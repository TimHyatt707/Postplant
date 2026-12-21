import { FLAG_ALIVE, type HurtEvent, type KillEvent, type Replay, type Round, type ShotEvent } from "@cs2v/replay-format";
import { teamAt } from "./stats";

/**
 * Duel analyzer. A duel is a 1v1 fight between two enemies, anchored on bullet damage between
 * them and ending with one killing the other. Every shot in it is graded by the shooter's
 * speed against the weapon's accurate-speed line (34% of its top speed), and the duel records
 * who won, headshots, and who saw whom first.
 */

/** Tunable rules, kept together so they can be adjusted against real demos. */
export const DUEL_CONFIG = {
  /** Hits between the same two players closer than this join one duel. */
  mergeGapSec: 2,
  /** How far before the first hit a duel can start (first aimed shot or first sighting). */
  lookbackSec: 3,
  /** How far back to look for when a sighting began. */
  sightLookbackSec: 10,
  /** A sighting has to hold for this many 16 Hz samples to count. */
  sightMinSamples: 2,
  /** In the exact-tick data, a sighting has to hold this many ticks (about 60 ms) to count. */
  sightMinTicks: 4,
  /** Reaction time only counts a first shot this soon after first sight; later is holding, not reacting. */
  reactionMaxMs: 1500,
  /** A first shot sooner than this after first sight is pre-aimed or pre-fired, not a reaction. */
  reactionMinMs: 100,
  /** The winner dying this soon after the duel marks it "traded". */
  tradeSec: 4,
  /** Aim attribution: a shot belongs to the duel if the aim is within max(minAimDeg, body angle + aimMarginDeg). */
  minAimDeg: 4,
  aimMarginDeg: 2,
  /** Half the width of a player model, for the body angle. */
  bodyRadius: 16,
  /** Accurate speed as a share of the weapon's top speed. */
  accurateShare: 0.34,
  /** Up to this many times the threshold is "slightly moving"; above it, "moving". */
  slightFactor: 1.5,
  /** A shot is counter-strafed when the shooter was above the threshold this recently. */
  strafeWindowMs: 200,
  /** Shots closer together than this are one burst. */
  burstGapMs: 250,
  /** The first N bullets of a burst weigh 1, later ones `sprayWeight`. */
  burstFullBullets: 3,
  sprayWeight: 0.5,
  /** The peeker is the one moving at least this much faster at first sight. */
  peekerSpeedGap: 20,
};

/**
 * Weapons that count for duels, with their top speed (units/s) unscoped and scoped.
 * AWP and SSG 08 are included as rifles; remove them here to leave snipers out.
 */
export const DUEL_WEAPONS: Record<string, { label: string; speed: number; scopedSpeed?: number }> = {
  ak47: { label: "AK-47", speed: 215 },
  galilar: { label: "Galil AR", speed: 215 },
  m4a1: { label: "M4A4", speed: 225 },
  m4a1_silencer: { label: "M4A1-S", speed: 225 },
  famas: { label: "FAMAS", speed: 220 },
  aug: { label: "AUG", speed: 220, scopedSpeed: 150 },
  sg556: { label: "SG 553", speed: 210, scopedSpeed: 150 },
  awp: { label: "AWP", speed: 200, scopedSpeed: 100 },
  ssg08: { label: "SSG 08", speed: 230 },
};

/** Normalises "weapon_m4a1_silencer_off" and the like to the table's keys. */
export function weaponKey(code: string): string {
  return code.replace(/^weapon_/, "").replace(/_off$/, "");
}

export function isDuelWeapon(code: string): boolean {
  return weaponKey(code) in DUEL_WEAPONS;
}

/** Top speed and accurate speed for a weapon, or null when it isn't a duel weapon. */
export function speedLimits(code: string, scoped = false): { max: number; accurate: number } | null {
  const w = DUEL_WEAPONS[weaponKey(code)];
  if (!w) return null;
  const max = scoped && w.scopedSpeed ? w.scopedSpeed : w.speed;
  return { max, accurate: max * DUEL_CONFIG.accurateShare };
}

export type ShotClass = "strafe" | "standing" | "slight" | "moving" | "air";

export const SHOT_CLASS_LABEL: Record<ShotClass, string> = {
  strafe: "Counter-strafed",
  standing: "Standing",
  slight: "Slightly moving",
  moving: "Moving",
  air: "In the air",
};

export interface DuelShot {
  tick: number;
  weapon: string;
  /** Horizontal speed, units/s. */
  speed: number;
  /** Top speed and accurate speed for this shot's weapon (and scope state). */
  max: number;
  threshold: number;
  cls: ShotClass;
  accurate: boolean;
  /** 1 when accurate; a moving shot scores at most 0.5, falling to 0 at top speed; 0 in the air. */
  score: number;
  /** 1 for the first bullets of a burst, less for later spray bullets. */
  weight: number;
  /** Bullet number within this burst, from 1. */
  bullet: number;
  hit: boolean;
  head: boolean;
  damage: number;
  duck: boolean;
  scoped: boolean;
  /** For counter-strafed shots: approximate time from the last moment above the threshold to the shot. */
  stopMs?: number;
}

export interface DuelSide {
  player: number;
  /** Main weapon in the duel (most shots, else what they held). */
  weapon: string;
  shots: DuelShot[];
  hits: number;
  headHits: number;
  damage: number;
  hpStart: number;
  firstShotTick: number | null;
  firstHitTick: number | null;
  /** When this player first had the other spotted, for this engagement. */
  sightTick: number | null;
  /** True when sightTick comes from the exact-tick data, false when from the 16 Hz track (±60 ms). */
  sightExact: boolean;
  /** Duel accuracy rating 0..100; null with fewer than 2 graded shots. */
  rating: number | null;
  accurateShots: number;
  inaccurateHits: number;
  counterStrafes: number;
  /** Shots fired in the air, and whether any burst had 2+ of them (a jump spray). */
  jumpShots: number;
  jumpSpray: boolean;
  /** Shots fired after moving (counter-strafed, slightly moving or moving). */
  movingStarts: number;
  /** First sight to first shot, only when it was a real reaction (see `reaction`). */
  reactionMs: number | null;
  /**
   * reaction: fired 100 ms to 1.5 s after first seeing them. prefire: fired before or within 100 ms
   * of seeing them (pre-aimed, wide-swung or pre-fired). held: saw them well before the fight or
   * waited over 1.5 s. none: no shot or no spotting data.
   */
  reaction: "reaction" | "prefire" | "held" | "none";
  /** Speed at first sight, units/s (from the 16 Hz track). */
  speedAtSight: number | null;
}

export interface Duel {
  id: number;
  roundIndex: number;
  roundNumber: number;
  startTick: number;
  endTick: number;
  /** sides[0] is always the winner. */
  sides: [DuelSide, DuelSide];
  kind: "mutual" | "onesided";
  headshotKill: boolean;
  distance: number;
  place: string;
  /** 0 winner saw first, 1 loser saw first, -1 at the same moment, null unknown. */
  seenFirst: 0 | 1 | -1 | null;
  seenFirstMs: number | null;
  /** 0 or 1 into sides, null when neither was clearly moving faster. */
  peeker: 0 | 1 | null;
  crossfire: boolean;
  traded: boolean;
  smoke: boolean;
  wallbang: boolean;
  flashed: boolean;
  /** Either player sprayed (2+ shots in one burst) while in the air. */
  jumpSpray: boolean;
}

export interface PlayerDuelStats {
  player: number;
  duels: number;
  wins: number;
  rating: number | null;
  shots: number;
  accurateShots: number;
  inaccurateHits: number;
  hits: number;
  /** Duels in which they jump-sprayed, and how many of those they won. */
  jumpSprays: number;
  jumpSprayWins: number;
  headshotKills: number;
  counterStrafes: number;
  movingStarts: number;
  seenFirst: number;
  sightKnown: number;
  winsSeenFirst: number;
  winsSeenSecond: number;
  duelsSeenSecond: number;
  /** Median reaction, only with at least 3 clean reactions. */
  reactionMedianMs: number | null;
  /** Duels that counted as clean reactions, and ones where they pre-aimed or pre-fired. */
  reactions: number;
  prefires: number;
  byWeapon: { weapon: string; duels: number; wins: number; rating: number | null; shots: number; accurate: number }[];
  vs: { opponent: number; duels: number; wins: number; rating: number | null }[];
  /** Shots by speed as a share of top speed, in 5% bins from 0 to 100% (last bin: above). */
  speedHist: number[];
}

export interface DuelReport {
  duels: Duel[];
  players: PlayerDuelStats[];
  /** Replay has per-shot speed (parsed after duels were added). */
  hasMovement: boolean;
  /** Replay has spotting data. */
  hasSpotting: boolean;
}

interface Seed {
  tick: number;
  a: number;
  b: number;
  kill?: KillEvent;
  hurt?: HurtEvent;
}

const sampleAt = (replay: Replay, round: Round, tick: number) =>
  Math.max(0, Math.min(round.tracks.sampleCount - 1, Math.floor((tick - round.tracks.firstTick) / replay.meta.sampleStride)));

function posAt(replay: Replay, round: Round, p: number, tick: number): [number, number, number] {
  const t = round.tracks;
  const P = replay.players.length;
  const f = (tick - t.firstTick) / replay.meta.sampleStride;
  const s0 = Math.max(0, Math.min(t.sampleCount - 1, Math.floor(f)));
  const s1 = Math.min(t.sampleCount - 1, s0 + 1);
  const k = Math.max(0, Math.min(1, f - s0));
  const i0 = s0 * P + p;
  const i1 = s1 * P + p;
  return [t.x[i0] + (t.x[i1] - t.x[i0]) * k, t.y[i0] + (t.y[i1] - t.y[i0]) * k, t.z[i0] + (t.z[i1] - t.z[i0]) * k];
}

/** Horizontal speed from the 16 Hz track, between sample s-1 and s. */
function trackSpeed(replay: Replay, round: Round, p: number, s: number): number {
  if (s <= 0) return 0;
  const t = round.tracks;
  const P = replay.players.length;
  const i = s * P + p;
  const j = i - P;
  if (!(t.flags[i] & FLAG_ALIVE) || !(t.flags[j] & FLAG_ALIVE)) return 0;
  const d = Math.hypot(t.x[i] - t.x[j], t.y[i] - t.y[j]);
  const v = (d * replay.meta.tickRate) / replay.meta.sampleStride;
  return v > 400 ? 0 : v; // teleports, respawns
}

function angleDiff(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

/** Is `shooter`'s aim at `tick` pointing at `target`? Returns the angle off, or null if not. */
function aimOff(replay: Replay, round: Round, shot: ShotEvent, target: number): number | null {
  const P = replay.players.length;
  const s = sampleAt(replay, round, shot.tick);
  if (!(round.tracks.flags[s * P + target] & FLAG_ALIVE)) return null;
  const [x0, y0, z0] = posAt(replay, round, shot.player, shot.tick);
  const [x1, y1, z1] = posAt(replay, round, target, shot.tick);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return 0;
  const yaw = shot.yaw ?? round.tracks.yaw[s * P + shot.player];
  const bearing = (Math.atan2(dy, dx) * 180) / Math.PI;
  const body = (Math.atan(DUEL_CONFIG.bodyRadius / dist) * 180) / Math.PI;
  const limit = Math.max(DUEL_CONFIG.minAimDeg, body + DUEL_CONFIG.aimMarginDeg);
  const off = angleDiff(yaw, bearing);
  if (off > limit) return null;
  if (shot.pitch !== undefined) {
    // Game pitch: positive looks down. Aim at the body's middle, about 40 units above the feet.
    const want = (-Math.atan2(z1 + 40 - (z0 + 64), dist) * 180) / Math.PI;
    const pitch = shot.pitch > 180 ? shot.pitch - 360 : shot.pitch;
    if (Math.abs(pitch - want) > limit + 6) return null;
  }
  return off;
}

/** Does `viewer` have `target` spotted at sample s? */
function sees(replay: Replay, round: Round, viewer: number, target: number, s: number): boolean {
  const sp = round.tracks.spotted;
  if (!sp || viewer >= 32) return false;
  return ((sp[s * replay.players.length + target] >>> viewer) & 1) === 1;
}

/** When `viewer` first saw `target` for this fight, and whether that tick is exact (64 Hz) or from the 16 Hz track. */
interface Sight {
  tick: number;
  exact: boolean;
}

/** Sighting from the exact-tick data around fights, or undefined when no window covers it. */
function fineSight(round: Round, viewer: number, target: number, from: number, anchorTick: number): Sight | null | undefined {
  const win = round.sightWindows;
  const sight = round.sight;
  if (!win || !sight) return undefined;
  // The window that holds the anchor (the first hit or the kill).
  let ws = -1;
  let we = -1;
  for (let i = 0; i < win.length; i += 2) {
    if (win[i] <= anchorTick && anchorTick <= win[i + 1] + 1) {
      ws = win[i];
      we = win[i + 1];
      break;
    }
  }
  if (ws < 0) return undefined;
  let best: Sight | null = null;
  for (let i = 0; i < sight.length; i += 4) {
    if (sight[i] !== viewer || sight[i + 1] !== target) continue;
    const f = sight[i + 2];
    const t = sight[i + 3];
    if (f < ws || f > we || t < from || f > anchorTick) continue;
    // Ignore one-tick flickers unless the sighting runs into the anchor.
    if (t - f + 1 < DUEL_CONFIG.sightMinTicks && t < anchorTick - 1) continue;
    if (!best || f < best.tick) best = { tick: f, exact: f > ws };
  }
  return best;
}

/** When `viewer` first had `target` spotted for this fight (searching from `from` to the anchor), or null. */
function sightStart(replay: Replay, round: Round, viewer: number, target: number, from: number, anchorTick: number): Sight | null {
  if (!round.tracks.spotted) return null;
  const fine = fineSight(round, viewer, target, from, anchorTick);
  if (fine && fine.exact) return fine;
  // Coarse: the 16 Hz track. Earliest held sighting at or after `from`, walked back to when it began.
  const rate = replay.meta.tickRate;
  const sFrom = sampleAt(replay, round, fine ? fine.tick : from);
  const sAnchor = sampleAt(replay, round, anchorTick);
  const sMin = sampleAt(replay, round, Math.max(round.freezeEndTick, anchorTick - DUEL_CONFIG.sightLookbackSec * rate));
  let s = -1;
  for (let i = sFrom; i <= sAnchor; i++) {
    let held = true;
    for (let k = 0; k < DUEL_CONFIG.sightMinSamples; k++) {
      if (!sees(replay, round, viewer, target, Math.min(round.tracks.sampleCount - 1, i + k))) held = false;
    }
    if (held) {
      s = i;
      break;
    }
  }
  if (s < 0) return fine ?? null;
  while (s > sMin && sees(replay, round, viewer, target, s - 1)) s--;
  return { tick: round.tracks.firstTick + s * replay.meta.sampleStride, exact: false };
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function ratingOf(shots: DuelShot[]): number | null {
  if (shots.length < 2) return null;
  let w = 0;
  let s = 0;
  for (const x of shots) {
    w += x.weight;
    s += x.weight * x.score;
  }
  return w > 0 ? Math.round((100 * s) / w) : null;
}

/** Grades one shot by the shooter's speed. Returns null without speed data or for a non-duel weapon. */
export function gradeShot(
  shot: ShotEvent,
  recentMaxSpeed: number,
  lastFastTick: number | null,
  tickRate: number,
): Omit<DuelShot, "weight" | "bullet" | "hit" | "head" | "damage"> | null {
  const lim = speedLimits(shot.weapon, !!shot.scoped);
  if (!lim || shot.speed === undefined) return null;
  const v = shot.speed;
  const air = shot.air ?? Math.abs(shot.vz ?? 0) > 20;
  let cls: ShotClass;
  if (air) cls = "air";
  else if (v <= lim.accurate) cls = recentMaxSpeed > lim.accurate ? "strafe" : "standing";
  else if (v <= lim.accurate * DUEL_CONFIG.slightFactor) cls = "slight";
  else cls = "moving";
  const accurate = cls === "strafe" || cls === "standing";
  // Accurate shots score 1. Moving shots score at most 0.5, falling to 0 at top speed, so a duel
  // fought entirely on the move can't grade better than D.
  const score = air ? 0 : accurate ? 1 : 0.5 * (1 - Math.max(0, Math.min(1, (v - lim.accurate) / (lim.max - lim.accurate))));
  return {
    tick: shot.tick,
    weapon: weaponKey(shot.weapon),
    speed: v,
    max: lim.max,
    threshold: lim.accurate,
    cls,
    accurate,
    score,
    duck: !!shot.duck,
    scoped: !!shot.scoped,
    ...(cls === "strafe" && lastFastTick !== null ? { stopMs: Math.round(((shot.tick - lastFastTick) * 1000) / tickRate) } : {}),
  };
}

/** Finds and analyses every duel in the match. */
export function analyzeDuels(replay: Replay): DuelReport {
  const rate = replay.meta.tickRate;
  const P = replay.players.length;
  const duels: Duel[] = [];
  let hasMovement = false;
  let hasSpotting = false;

  replay.rounds.forEach((round, roundIndex) => {
    if (round.tracks.spotted) hasSpotting = true;
    const enemy = (a: number, b: number, tick: number) =>
      a >= 0 && b >= 0 && a !== b && teamAt(replay, round, a, tick) !== teamAt(replay, round, b, tick);
    const shots: ShotEvent[] = [];
    const seeds: Seed[] = [];
    const kills: KillEvent[] = [];
    for (const e of round.events) {
      if (e.type === "shot") {
        if (e.player >= 0) shots.push(e);
        if (e.speed !== undefined) hasMovement = true;
      } else if (e.type === "hurt") {
        if (enemy(e.attacker, e.victim, e.tick) && isGun(e.weapon)) seeds.push({ tick: e.tick, a: e.attacker, b: e.victim, hurt: e });
      } else if (e.type === "kill") {
        kills.push(e);
        if (enemy(e.attacker, e.victim, e.tick) && isGun(e.weapon)) seeds.push({ tick: e.tick, a: e.attacker, b: e.victim, kill: e });
      }
    }

    // Group seeds per pair, merging close ones.
    const groups: { a: number; b: number; seeds: Seed[] }[] = [];
    const open = new Map<string, { a: number; b: number; seeds: Seed[] }>();
    for (const sd of seeds) {
      const key = sd.a < sd.b ? `${sd.a}:${sd.b}` : `${sd.b}:${sd.a}`;
      const g = open.get(key);
      if (g && sd.tick - g.seeds[g.seeds.length - 1].tick <= DUEL_CONFIG.mergeGapSec * rate) g.seeds.push(sd);
      else {
        const ng = { a: Math.min(sd.a, sd.b), b: Math.max(sd.a, sd.b), seeds: [sd] };
        open.set(key, ng);
        groups.push(ng);
      }
    }

    // Spans of every engagement, decided or not, for crossfire detection.
    const spans = groups.map((g) => ({ a: g.a, b: g.b, t0: g.seeds[0].tick, t1: g.seeds[g.seeds.length - 1].tick }));

    for (const g of groups) {
      const kill = g.seeds.find((s) => s.kill)?.kill;
      if (!kill) continue; // only decided duels
      const winner = kill.attacker;
      const loser = kill.victim;
      const firstSeed = g.seeds[0].tick;
      const endTick = kill.tick;
      const prevEnd = Math.max(
        round.freezeEndTick,
        ...duels.filter((d) => d.roundIndex === roundIndex && sameDuelPair(d, winner, loser)).map((d) => d.endTick + 1),
      );
      const lookFrom = Math.max(prevEnd, firstSeed - DUEL_CONFIG.lookbackSec * rate);

      // Shots by either player at the other within the window.
      const mine = (p: number, other: number) =>
        shots.filter((s) => s.player === p && s.tick >= lookFrom && s.tick <= endTick && aimOff(replay, round, s, other) !== null);
      const wShots = mine(winner, loser);
      const lShots = mine(loser, winner);

      // Rifles only: every shot and hit from each side in the duel must be from a duel weapon,
      // and a player who never fired must have been holding one.
      const hurts = g.seeds.filter((s) => s.hurt).map((s) => s.hurt!);
      const usedWeapons = (p: number, ss: ShotEvent[]) => [
        ...ss.map((s) => s.weapon),
        ...hurts.filter((h) => h.attacker === p).map((h) => h.weapon),
        ...(kill.attacker === p ? [kill.weapon] : []),
      ];
      const heldAt = (p: number, tick: number) => replay.weapons[round.tracks.weapon[sampleAt(replay, round, tick) * P + p]] ?? "";
      const okSide = (p: number, ss: ShotEvent[]) => {
        const used = usedWeapons(p, ss);
        if (used.length) return used.every(isDuelWeapon);
        return isDuelWeapon(heldCode(heldAt(p, Math.max(round.startTick, endTick - replay.meta.sampleStride))));
      };
      if (!okSide(winner, wShots) || !okSide(loser, lShots)) continue;

      const firstShot = Math.min(wShots[0]?.tick ?? Infinity, lShots[0]?.tick ?? Infinity);
      const wSight = sightStart(replay, round, winner, loser, lookFrom, endTick);
      const lSight = sightStart(replay, round, loser, winner, lookFrom, endTick);
      const sightFloor = firstSeed - DUEL_CONFIG.lookbackSec * rate;
      const startCandidates = [firstSeed, firstShot];
      for (const t of [wSight, lSight]) if (t !== null && t.tick >= sightFloor) startCandidates.push(t.tick);
      const startTick = Math.max(round.freezeEndTick, Math.min(...startCandidates));

      const sides = [winner, loser].map((p, i) => {
        const other = i === 0 ? loser : winner;
        const ss = i === 0 ? wShots : lShots;
        return buildSide(replay, round, p, other, ss, hurts, kill, i === 0 ? wSight : lSight, sightFloor, startTick, endTick);
      }) as [DuelSide, DuelSide];

      const [wx, wy, wz] = posAt(replay, round, winner, endTick);
      const [lx, ly, lz] = posAt(replay, round, loser, endTick);
      const place = replay.places?.[round.tracks.place?.[sampleAt(replay, round, endTick) * P + loser] ?? 0] ?? "";

      let seenFirst: Duel["seenFirst"] = null;
      let seenFirstMs: number | null = null;
      const wT = wSight?.tick ?? null;
      const lT = lSight?.tick ?? null;
      if (wT !== null || lT !== null) {
        if (wT !== null && (lT === null || wT < lT)) seenFirst = 0;
        else if (lT !== null && (wT === null || lT < wT)) seenFirst = 1;
        else seenFirst = -1;
        if (wT !== null && lT !== null) seenFirstMs = Math.round((Math.abs(wT - lT) * 1000) / rate);
      }
      let peeker: Duel["peeker"] = null;
      const v0 = sides[0].speedAtSight;
      const v1 = sides[1].speedAtSight;
      if (v0 !== null && v1 !== null && Math.abs(v0 - v1) >= DUEL_CONFIG.peekerSpeedGap) peeker = v0 > v1 ? 0 : 1;

      const crossfire = spans.some(
        (s) => !(s.a === g.a && s.b === g.b) && (s.a === winner || s.b === winner || s.a === loser || s.b === loser) && s.t0 <= endTick && s.t1 >= startTick,
      );
      const traded = kills.some((k) => k.victim === winner && k.tick > endTick && k.tick <= endTick + DUEL_CONFIG.tradeSec * rate);
      const flashedAt = (p: number) => {
        for (let s = sampleAt(replay, round, startTick); s <= sampleAt(replay, round, endTick); s++) if (round.tracks.flash[s * P + p] > 0) return true;
        return false;
      };

      duels.push({
        id: duels.length,
        roundIndex,
        roundNumber: round.number,
        startTick,
        endTick,
        sides,
        kind: lShots.length > 0 || hurts.some((h) => h.attacker === loser) ? "mutual" : "onesided",
        headshotKill: kill.headshot,
        distance: Math.round(Math.hypot(wx - lx, wy - ly, wz - lz)),
        place,
        seenFirst,
        seenFirstMs,
        peeker,
        crossfire,
        traded,
        smoke: kill.throughSmoke,
        wallbang: kill.wallbang,
        flashed: kill.attackerBlind || flashedAt(winner) || flashedAt(loser),
        jumpSpray: sides[0].jumpSpray || sides[1].jumpSpray,
      });
    }
  });

  return { duels, players: playerStats(replay, duels), hasMovement, hasSpotting };
}

function sameDuelPair(d: Duel, a: number, b: number) {
  const p = d.sides[0].player;
  const q = d.sides[1].player;
  return (p === a && q === b) || (p === b && q === a);
}

const NOT_GUN = /hegrenade|inferno|molotov|incgrenade|flashbang|smokegrenade|decoy|knife|bayonet|taser|world|c4|^$/;
function isGun(code: string) {
  return !NOT_GUN.test(code);
}

/** Held-weapon names in the tracks are display names ("AK-47"); map them to codes. */
const HELD_TO_CODE: Record<string, string> = {
  "AK-47": "ak47", "Galil AR": "galilar", M4A4: "m4a1", "M4A1-S": "m4a1_silencer", FAMAS: "famas",
  AUG: "aug", "SG 553": "sg556", AWP: "awp", "SSG 08": "ssg08",
};
function heldCode(name: string): string {
  return HELD_TO_CODE[name] ?? name.toLowerCase().replace(/[^a-z0-9_]/g, "");
}

function buildSide(
  replay: Replay,
  round: Round,
  p: number,
  other: number,
  ss: ShotEvent[],
  hurts: HurtEvent[],
  kill: KillEvent,
  sight: Sight | null,
  sightFloor: number,
  startTick: number,
  endTick: number,
): DuelSide {
  const rate = replay.meta.tickRate;
  const P = replay.players.length;
  const myHurts = hurts.filter((h) => h.attacker === p && h.victim === other);
  const used = new Set<HurtEvent>();
  const out: DuelShot[] = [];
  let lastShotTick = -Infinity;
  let bullet = 0;
  for (const shot of ss) {
    bullet = shot.tick - lastShotTick <= (DUEL_CONFIG.burstGapMs * rate) / 1000 ? bullet + 1 : 1;
    lastShotTick = shot.tick;
    // Recent speed from the 16 Hz track (the window before the shot), plus the shot's own speed.
    const s = sampleAt(replay, round, shot.tick);
    const back = Math.ceil((DUEL_CONFIG.strafeWindowMs * rate) / 1000 / replay.meta.sampleStride);
    const lim = speedLimits(shot.weapon, !!shot.scoped);
    let recentMax = 0;
    let lastFast: number | null = null;
    for (let k = s; k >= Math.max(1, s - back); k--) {
      const v = trackSpeed(replay, round, p, k);
      recentMax = Math.max(recentMax, v);
      if (lastFast === null && lim && v > lim.accurate) lastFast = round.tracks.firstTick + k * replay.meta.sampleStride;
    }
    // Counter-strafing is about how a burst starts: later bullets in it are judged on speed alone.
    const g = gradeShot(shot, bullet === 1 ? recentMax : 0, lastFast, rate);
    const hit = myHurts.find((h) => !used.has(h) && h.tick >= shot.tick && h.tick <= shot.tick + 2);
    if (hit) used.add(hit);
    if (!g) continue;
    out.push({
      ...g,
      weight: bullet <= DUEL_CONFIG.burstFullBullets ? 1 : DUEL_CONFIG.sprayWeight,
      bullet,
      hit: !!hit,
      head: hit?.hitgroup === "head",
      damage: hit?.damage ?? 0,
    });
  }

  const weaponCount = new Map<string, number>();
  for (const s of ss) weaponCount.set(weaponKey(s.weapon), (weaponCount.get(weaponKey(s.weapon)) ?? 0) + 1);
  let weapon = [...weaponCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!weapon) {
    const h = myHurts[0]?.weapon ?? (kill.attacker === p ? kill.weapon : "");
    weapon = h ? weaponKey(h) : heldCode(replay.weapons[round.tracks.weapon[sampleAt(replay, round, endTick - replay.meta.sampleStride) * P + p]] ?? "");
  }

  const hpStart = round.tracks.health[sampleAt(replay, round, startTick) * P + p];
  const firstShotTick = ss[0]?.tick ?? null;
  const sightTick = sight?.tick ?? null;
  const sightS = sightTick !== null ? sampleAt(replay, round, sightTick) : null;
  let reaction: DuelSide["reaction"] = "none";
  let reactionMs: number | null = null;
  if (sightTick !== null && firstShotTick !== null) {
    const ms = ((firstShotTick - sightTick) * 1000) / rate;
    if (sightTick < sightFloor || ms > DUEL_CONFIG.reactionMaxMs) reaction = "held";
    else if (ms < DUEL_CONFIG.reactionMinMs) reaction = "prefire";
    else {
      reaction = "reaction";
      reactionMs = Math.round(ms);
    }
  } else if (firstShotTick !== null && round.tracks.spotted) {
    reaction = "prefire"; // fired without ever having them spotted
  }
  return {
    player: p,
    weapon,
    shots: out,
    hits: myHurts.length,
    headHits: myHurts.filter((h) => h.hitgroup === "head").length,
    damage: myHurts.reduce((a, h) => a + h.damage, 0),
    hpStart,
    firstShotTick,
    firstHitTick: myHurts[0]?.tick ?? null,
    sightTick,
    sightExact: !!sight?.exact,
    rating: ratingOf(out),
    accurateShots: out.filter((s) => s.accurate).length,
    inaccurateHits: out.filter((s) => s.hit && !s.accurate).length,
    counterStrafes: out.filter((s) => s.cls === "strafe").length,
    jumpShots: out.filter((s) => s.cls === "air").length,
    jumpSpray: hasJumpSpray(out),
    movingStarts: out.filter((s) => s.cls === "strafe" || s.cls === "slight" || s.cls === "moving").length,
    reactionMs,
    reaction,
    speedAtSight: sightS !== null ? Math.round(trackSpeed(replay, round, p, sightS)) : null,
  };
}

/** A burst (shots closer than burstGapMs) with at least 2 shots fired in the air. */
function hasJumpSpray(shots: DuelShot[]): boolean {
  let inAir = 0;
  for (const s of shots) {
    if (s.bullet === 1) inAir = 0;
    if (s.cls === "air") inAir++;
    if (inAir >= 2) return true;
  }
  return false;
}

function playerStats(replay: Replay, duels: Duel[]): PlayerDuelStats[] {
  return replay.players.map((_, player) => {
    const mine = duels.filter((d) => d.sides[0].player === player || d.sides[1].player === player);
    const side = (d: Duel) => (d.sides[0].player === player ? 0 : 1);
    const ratings = mine.map((d) => d.sides[side(d)].rating).filter((r): r is number => r !== null);
    const allShots = mine.flatMap((d) => d.sides[side(d)].shots);
    const speedHist = new Array(21).fill(0);
    for (const s of allShots) speedHist[Math.min(20, Math.floor((s.speed / s.max) * 20))]++;
    const known = mine.filter((d) => d.seenFirst === 0 || d.seenFirst === 1);
    const sawFirst = known.filter((d) => d.seenFirst === side(d));
    const sawSecond = known.filter((d) => d.seenFirst !== side(d));
    const won = (d: Duel) => side(d) === 0;

    const groupBy = <K,>(key: (d: Duel) => K) => {
      const m = new Map<K, Duel[]>();
      for (const d of mine) {
        const k = key(d);
        m.set(k, [...(m.get(k) ?? []), d]);
      }
      return m;
    };
    const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

    return {
      player,
      duels: mine.length,
      wins: mine.filter(won).length,
      rating: avg(ratings),
      shots: allShots.length,
      accurateShots: allShots.filter((s) => s.accurate).length,
      inaccurateHits: allShots.filter((s) => s.hit && !s.accurate).length,
      hits: allShots.filter((s) => s.hit).length,
      jumpSprays: mine.filter((d) => d.sides[side(d)].jumpSpray).length,
      jumpSprayWins: mine.filter((d) => won(d) && d.sides[side(d)].jumpSpray).length,
      headshotKills: mine.filter((d) => won(d) && d.headshotKill).length,
      counterStrafes: allShots.filter((s) => s.cls === "strafe").length,
      movingStarts: allShots.filter((s) => s.cls === "strafe" || s.cls === "slight" || s.cls === "moving").length,
      seenFirst: sawFirst.length,
      sightKnown: known.length,
      winsSeenFirst: sawFirst.filter(won).length,
      winsSeenSecond: sawSecond.filter(won).length,
      duelsSeenSecond: sawSecond.length,
      ...(() => {
        const rs = mine.map((d) => d.sides[side(d)].reactionMs).filter((r): r is number => r !== null);
        return {
          reactionMedianMs: rs.length >= 3 ? median(rs) : null,
          reactions: rs.length,
          prefires: mine.filter((d) => d.sides[side(d)].reaction === "prefire").length,
        };
      })(),
      byWeapon: [...groupBy((d) => d.sides[side(d)].weapon).entries()]
        .map(([weapon, ds]) => {
          const sh = ds.flatMap((d) => d.sides[side(d)].shots);
          return {
            weapon,
            duels: ds.length,
            wins: ds.filter(won).length,
            rating: avg(ds.map((d) => d.sides[side(d)].rating).filter((r): r is number => r !== null)),
            shots: sh.length,
            accurate: sh.filter((s) => s.accurate).length,
          };
        })
        .sort((a, b) => b.duels - a.duels),
      vs: [...groupBy((d) => d.sides[1 - side(d)].player).entries()]
        .map(([opponent, ds]) => ({
          opponent,
          duels: ds.length,
          wins: ds.filter(won).length,
          rating: avg(ds.map((d) => d.sides[side(d)].rating).filter((r): r is number => r !== null)),
        }))
        .sort((a, b) => b.duels - a.duels),
      speedHist,
    };
  });
}

/** Weapon label for display. */
export function duelWeaponLabel(code: string): string {
  return DUEL_WEAPONS[weaponKey(code)]?.label ?? code;
}

/** A player's speed over a tick range from the 16 Hz track, for the duel strip: [tick, units/s][]. */
export function speedSeries(replay: Replay, roundIndex: number, player: number, from: number, to: number): [number, number][] {
  const round = replay.rounds[roundIndex];
  const out: [number, number][] = [];
  for (let s = sampleAt(replay, round, from); s <= sampleAt(replay, round, to); s++) {
    out.push([round.tracks.firstTick + s * replay.meta.sampleStride, trackSpeed(replay, round, player, s)]);
  }
  return out;
}

export const SHOT_CLASS_COLOR: Record<ShotClass, string> = {
  strafe: "#4cd964",
  standing: "#4cd964",
  slight: "#f5a524",
  moving: "#ff4d4d",
  air: "#ff4d4d",
};

export type GradeLetter = "A" | "B" | "C" | "D" | "F";

/** A duel rating as a letter grade with a plain-words meaning. */
export function gradeOf(rating: number | null): { letter: GradeLetter; label: string; tone: "good" | "ok" | "bad" } | null {
  if (rating === null) return null;
  if (rating >= 90) return { letter: "A", label: "Stopped for every shot", tone: "good" };
  if (rating >= 75) return { letter: "B", label: "Mostly stopped", tone: "good" };
  if (rating >= 55) return { letter: "C", label: "Mixed: some shots on the move", tone: "ok" };
  if (rating >= 35) return { letter: "D", label: "Often shooting while moving", tone: "bad" };
  return { letter: "F", label: "Shooting on the run", tone: "bad" };
}

export const GRADE_SCALE: { letter: GradeLetter; range: string; label: string }[] = [
  { letter: "A", range: "90–100", label: "Stopped for every shot" },
  { letter: "B", range: "75–89", label: "Mostly stopped" },
  { letter: "C", range: "55–74", label: "Mixed: some shots on the move" },
  { letter: "D", range: "35–54", label: "Often shooting while moving" },
  { letter: "F", range: "0–34", label: "Shooting on the run" },
];

/** Shots split by whether the shooter was stopped and whether the bullet hit. */
export function shotQuadrants(shots: DuelShot[]) {
  return {
    accurateHit: shots.filter((s) => s.accurate && s.hit).length,
    accurateMiss: shots.filter((s) => s.accurate && !s.hit).length,
    inaccurateHit: shots.filter((s) => !s.accurate && s.hit).length,
    inaccurateMiss: shots.filter((s) => !s.accurate && !s.hit).length,
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One side of a duel in a sentence, e.g. "ropz stopped for both shots and won with a headshot". */
function sideSentence(d: Duel, i: 0 | 1, name: (p: number) => string): string {
  const s = d.sides[i];
  const who = name(s.player);
  const n = s.shots.length;
  const acc = s.accurateShots;
  let move: string;
  if (n === 0) move = s.hits > 0 ? "hit without a graded shot" : "never fired back";
  else if (acc === n) move = n === 1 ? "stopped for their one shot" : n === 2 ? "stopped for both shots" : `stopped for all ${n} shots`;
  else if (acc === 0) move = n === 1 ? "fired their one shot on the move" : n === 2 ? "fired both shots on the move" : `fired all ${n} shots on the move`;
  else move = `stopped for ${acc} of ${n} shots`;
  if (s.counterStrafes > 0 && n > 0) move += " with a counter-strafe";
  let out = `${who} ${move}`;
  if (i === 0) out += d.headshotKill ? " and won with a headshot" : " and won";
  else if (s.hits > 0 && n > 0) out += `, landing ${plural(s.hits, "hit")}`;
  if (s.inaccurateHits > 0) {
    out +=
      s.inaccurateHits === s.hits
        ? s.hits === 1 ? ", but that hit came while moving" : s.hits === 2 ? ", but both hits came while moving" : `, but all ${s.hits} hits came while moving`
        : `, but ${s.inaccurateHits} of ${s.hits} hits came while moving`;
  }
  return `${out}.`;
}

/** The duel in two or three plain sentences. */
export function duelVerdict(d: Duel, name: (p: number) => string): string {
  const parts = [sideSentence(d, 0, name), sideSentence(d, 1, name)];
  for (const sd of d.sides) {
    if (sd.jumpSpray) parts.push(`${name(sd.player)} jump-sprayed (${plural(sd.jumpShots, "shot")} in the air).`);
  }
  if (d.seenFirst === 0 || d.seenFirst === 1) {
    const a = name(d.sides[d.seenFirst].player);
    const b = name(d.sides[1 - d.seenFirst].player);
    parts.push(`${a} saw ${b} first${d.seenFirstMs !== null && d.seenFirstMs > 0 ? `, ${d.seenFirstMs} ms earlier` : ""}.`);
  } else if (d.seenFirst === -1) parts.push("They saw each other at the same moment.");
  return parts.join(" ");
}

/** Plain-words takeaways for one player. */
export function playerTakeaways(s: PlayerDuelStats, opponentName: (p: number) => string): { tone: "good" | "bad" | "info"; text: string }[] {
  const out: { tone: "good" | "bad" | "info"; text: string }[] = [];
  const pc = (a: number, b: number) => Math.round((a / b) * 100);
  if (s.shots >= 3) {
    const p = pc(s.accurateShots, s.shots);
    const g = gradeOf(s.rating);
    out.push({
      tone: p >= 70 ? "good" : p < 45 ? "bad" : "info",
      text: `Stopped before shooting on ${p}% of shots${g ? ` (grade ${g.letter}: ${g.label.toLowerCase()})` : ""}.`,
    });
  }
  if (s.hits >= 2 && s.inaccurateHits > 0) {
    out.push({
      tone: s.inaccurateHits / s.hits > 0.3 ? "bad" : "info",
      text: `${s.inaccurateHits} of ${s.hits} hits landed while moving. Those are lucky hits that won't repeat reliably.`,
    });
  }
  if (s.movingStarts >= 3) {
    const p = pc(s.counterStrafes, s.movingStarts);
    out.push({ tone: p >= 50 ? "good" : "bad", text: `When moving before a fight, counter-strafed to a stop ${p}% of the time.` });
  }
  if (s.seenFirst >= 2 && s.duelsSeenSecond >= 2) {
    const a = pc(s.winsSeenFirst, s.seenFirst);
    const b = pc(s.winsSeenSecond, s.duelsSeenSecond);
    out.push({ tone: "info", text: `Wins ${a}% of duels when seeing the enemy first, and ${b}% when seen first.` });
  }
  if (s.jumpSprays > 0) {
    out.push({
      tone: "bad",
      text: `Jump-sprayed in ${plural(s.jumpSprays, "duel")} and won ${s.jumpSprayWins}. Shots in the air are wildly inaccurate.`,
    });
  }
  const tough = s.vs.find((v) => v.duels >= 2 && v.wins * 2 < v.duels);
  if (tough) out.push({ tone: "bad", text: `Lost ${tough.duels - tough.wins} of ${tough.duels} duels against ${opponentName(tough.opponent)}.` });
  return out;
}
