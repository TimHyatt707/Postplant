import { FLAG_ALIVE, TEAM_CT, TEAM_T, type Grenade, type Replay, type Round } from "@cs2v/replay-format";
import { teamsOf } from "./heatmap";

/**
 * Whole-match insights: where players win and lose fights, how their utility performs,
 * and how they position. One pass gathers per-player aggregates; a scope (one player or
 * a team) merges them and turns the numbers into readable findings.
 */

export type Scope = { kind: "player"; player: number } | { kind: "team"; team: "a" | "b" };
export type NadeType = "he" | "fire" | "flash" | "smoke";

export interface PlaceStat {
  place: string;
  kills: number;
  deaths: number;
  damage: number;
  untradedDeaths: number;
  openingKills: number;
  openingDeaths: number;
  /** Utility damage from grenades that landed here. */
  utilDamage: number;
  /** Damage taken from enemy utility while standing here. */
  utilTaken: number;
  /** Seconds spent alive here (after freeze time). */
  time: number;
}

export interface NadeSpot {
  place: string;
  type: NadeType;
  thrown: number;
  damage: number;
  enemiesBlinded: number;
  teamBlinded: number;
  /** HE / fire that hit nobody, flashes that blinded no enemy. */
  wasted: number;
}

interface Agg {
  rounds: number;
  roundsT: number;
  roundsCT: number;
  kills: number;
  deaths: number;
  assists: number;
  headshots: number;
  damage: number;
  utilDamage: number;
  enemiesFlashed: number;
  blindSeconds: number;
  teamFlashed: number;
  flashAssists: number;
  openingKills: number;
  openingDeaths: number;
  tradedDeaths: number;
  tradeKills: number;
  clutches: number;
  clutchesWon: number;
  kastRounds: number;
  multi: [number, number, number, number]; // 2k, 3k, 4k, 5k rounds
  thrown: Record<NadeType, number>;
  wastedNades: number;
  utilRounds: number; // rounds with at least one grenade thrown
  distance: number; // world units moved
  mateDist: number; // sum of distance to nearest teammate
  mateSamples: number;
  deathTimeSum: number; // seconds since live, per death
  places: Map<string, PlaceStat>;
  spots: Map<string, NadeSpot>;
  setups: { t: Map<string, number>; ct: Map<string, number> };
}

export interface PlayerRow {
  player: number;
  name: string;
  kills: number;
  deaths: number;
  adr: number;
  rating: number;
  kast: number;
  impact: number;
  openingKills: number;
  openingDeaths: number;
  tradedPct: number;
  utilDamage: number;
  enemiesFlashed: number;
}

export interface Finding {
  tone: "good" | "bad" | "info";
  title: string;
  detail: string;
}

export interface Badge {
  name: string;
  detail: string;
  /** Who earned it (team view shows the holder). */
  player: number;
}

export interface Insights {
  label: string;
  players: number[];
  /** HLTV 2.0 (approx.); a team's is the average of its players. */
  rating: number;
  kast: number;
  impact: number;
  hasPlaces: boolean;
  rounds: number;
  kills: number;
  deaths: number;
  assists: number;
  adr: number;
  hsPct: number;
  openingKills: number;
  openingDeaths: number;
  tradedPct: number;
  tradeKills: number;
  clutches: number;
  clutchesWon: number;
  multi: [number, number, number, number];
  utilDamage: number;
  utilPerRound: number;
  nadesPerRound: number;
  enemiesFlashed: number;
  flashAssists: number;
  teamFlashed: number;
  thrown: Record<NadeType, number>;
  wastedNades: number;
  avgDeathTime: number;
  places: PlaceStat[];
  spots: NadeSpot[];
  setups: { t: [string, number][]; ct: [string, number][]; roundsT: number; roundsCT: number };
  findings: Finding[];
  badges: Badge[];
  rows: PlayerRow[];
  plants: { site: string; count: number; won: number }[];
  sideWins: { t: [number, number]; ct: [number, number] };
}

const UTIL = /hegrenade|inferno|molotov|incgrenade/;
const TRADE_TICKS = 5 * 64;
const SETUP_SECONDS = 20;

/** "TopofMid" → "Top of Mid", "BombsiteA" → "A Site", "CTSpawn" → "CT Spawn". */
export function prettyPlace(p: string): string {
  if (!p) return "Unknown";
  const site = /^Bombsite([A-Z])$/.exec(p);
  if (site) return `${site[1]} Site`;
  return p
    .replace(/of(?=[A-Z])/g, " of ")
    .replace(/([a-z])([A-Z0-9])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

function nadeType(k: Grenade["kind"]): NadeType | null {
  if (k === "he") return "he";
  if (k === "flash") return "flash";
  if (k === "smoke") return "smoke";
  if (k === "molotov" || k === "incendiary") return "fire";
  return null;
}

function emptyAgg(): Agg {
  return {
    rounds: 0, roundsT: 0, roundsCT: 0, kills: 0, deaths: 0, assists: 0, headshots: 0, damage: 0, utilDamage: 0,
    enemiesFlashed: 0, blindSeconds: 0, teamFlashed: 0, flashAssists: 0, openingKills: 0, openingDeaths: 0,
    tradedDeaths: 0, tradeKills: 0, clutches: 0, clutchesWon: 0, kastRounds: 0, multi: [0, 0, 0, 0],
    thrown: { he: 0, fire: 0, flash: 0, smoke: 0 }, wastedNades: 0, utilRounds: 0, distance: 0, mateDist: 0, mateSamples: 0,
    deathTimeSum: 0, places: new Map(), spots: new Map(), setups: { t: new Map(), ct: new Map() },
  };
}

function placeStat(a: Agg, place: string): PlaceStat {
  let s = a.places.get(place);
  if (!s) {
    s = { place, kills: 0, deaths: 0, damage: 0, untradedDeaths: 0, openingKills: 0, openingDeaths: 0, utilDamage: 0, utilTaken: 0, time: 0 };
    a.places.set(place, s);
  }
  return s;
}

function spot(a: Agg, place: string, type: NadeType): NadeSpot {
  const key = `${type}:${place}`;
  let s = a.spots.get(key);
  if (!s) {
    s = { place, type, thrown: 0, damage: 0, enemiesBlinded: 0, teamBlinded: 0, wasted: 0 };
    a.spots.set(key, s);
  }
  return s;
}

const inc = (m: Map<string, number>, k: string, by = 1) => m.set(k, (m.get(k) ?? 0) + by);

interface Base {
  aggs: Agg[];
  /** Average world position of each callout, for drawing on the radar. */
  centers: Map<string, [number, number, number]>;
  plants: Map<string, { count: number; won: number; team: "a" | "b" }[]>;
  sideWins: { a: { t: [number, number]; ct: [number, number] }; b: { t: [number, number]; ct: [number, number] } };
  teams: ReturnType<typeof teamsOf>;
  hasPlaces: boolean;
}

const cache = new WeakMap<Replay, Base>();

function analyze(replay: Replay): Base {
  const hit = cache.get(replay);
  if (hit) return hit;
  const P = replay.players.length;
  const stride = replay.meta.sampleStride;
  const rate = replay.meta.tickRate;
  const names = replay.places ?? [];
  const hasPlaces = names.length > 1;
  const aggs = Array.from({ length: P }, emptyAgg);
  const teams = teamsOf(replay);
  const teamOf = new Array<"a" | "b">(P);
  for (const p of teams.a) teamOf[p] = "a";
  for (const p of teams.b) teamOf[p] = "b";

  // Callout lookup for arbitrary positions (grenade landings), built from where players stood.
  const CELL = 96;
  const grid = new Map<string, Map<number, number>>();
  const centerSum = new Map<number, [number, number, number, number]>();
  for (const r of replay.rounds) {
    const t = r.tracks;
    if (!t.place) continue;
    for (let i = 0; i < t.place.length; i += 2) {
      const pl = t.place[i];
      if (!pl || !(t.flags[i] & FLAG_ALIVE)) continue;
      const key = `${Math.floor(t.x[i] / CELL)},${Math.floor(t.y[i] / CELL)}`;
      let m = grid.get(key);
      if (!m) grid.set(key, (m = new Map()));
      m.set(pl, (m.get(pl) ?? 0) + 1);
      const c = centerSum.get(pl) ?? [0, 0, 0, 0];
      c[0] += t.x[i];
      c[1] += t.y[i];
      c[2] += t.z[i];
      c[3]++;
      centerSum.set(pl, c);
    }
  }
  const gridPlace = (x: number, y: number): string => {
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    for (let rad = 0; rad <= 3; rad++) {
      let best = 0, bestN = 0;
      for (let dx = -rad; dx <= rad; dx++)
        for (let dy = -rad; dy <= rad; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== rad) continue;
          const m = grid.get(`${cx + dx},${cy + dy}`);
          if (!m) continue;
          for (const [pl, n] of m) if (n > bestN) (best = pl), (bestN = n);
        }
      if (best) return names[best];
    }
    return "";
  };
  const centers = new Map<string, [number, number, number]>();
  for (const [pl, c] of centerSum) centers.set(names[pl], [c[0] / c[3], c[1] / c[3], c[2] / c[3]]);

  const plants = new Map<string, { count: number; won: number; team: "a" | "b" }[]>();
  const sideWins = { a: { t: [0, 0] as [number, number], ct: [0, 0] as [number, number] }, b: { t: [0, 0] as [number, number], ct: [0, 0] as [number, number] } };

  for (const r of replay.rounds) {
    const t = r.tracks;
    const sampleAt = (tick: number) => Math.max(0, Math.min(t.sampleCount - 1, Math.floor((tick - t.firstTick) / stride)));
    const s0 = sampleAt(r.freezeEndTick);
    const sideOf = (p: number) => (p >= 0 ? t.team[s0 * P + p] : 0);
    const placeAt = (p: number, tick: number) => (t.place ? names[t.place[sampleAt(tick) * P + p]] ?? "" : "");
    const endTick = r.endTick >= 0 ? r.endTick : r.lastTick;
    const live = (tick: number) => (tick - r.freezeEndTick) / rate;
    const enemies = (a: number, v: number) => a >= 0 && v >= 0 && a !== v && sideOf(a) !== sideOf(v) && sideOf(a) !== 0;

    // Who played, sides, round wins.
    const alive = { [TEAM_T]: new Set<number>(), [TEAM_CT]: new Set<number>() } as Record<number, Set<number>>;
    for (let p = 0; p < P; p++) {
      const side = sideOf(p);
      if (side !== TEAM_T && side !== TEAM_CT) continue;
      const a = aggs[p];
      a.rounds++;
      if (side === TEAM_T) a.roundsT++;
      else a.roundsCT++;
      if (t.flags[s0 * P + p] & FLAG_ALIVE) alive[side].add(p);
    }
    for (const tm of ["a", "b"] as const) {
      const anyP = (tm === "a" ? teams.a : teams.b).find((p) => sideOf(p) === TEAM_T || sideOf(p) === TEAM_CT);
      if (anyP === undefined || !r.winner) continue;
      const side = sideOf(anyP) === TEAM_T ? "t" : "ct";
      sideWins[tm][side][1]++;
      if (sideOf(anyP) === r.winner) sideWins[tm][side][0]++;
    }

    // Positioning: time per callout, distance moved, distance to nearest teammate, setups.
    const setupSample = sampleAt(r.freezeEndTick + SETUP_SECONDS * rate);
    for (let s = s0; s < t.sampleCount && t.firstTick + s * stride <= endTick; s++) {
      for (let p = 0; p < P; p++) {
        const i = s * P + p;
        if (!(t.flags[i] & FLAG_ALIVE)) continue;
        const a = aggs[p];
        const side = t.team[i];
        if (side !== TEAM_T && side !== TEAM_CT) continue;
        if (t.place) placeStat(a, names[t.place[i]] ?? "").time += stride / rate;
        if (s > s0 && t.flags[i - P] & FLAG_ALIVE) {
          const d = Math.hypot(t.x[i] - t.x[i - P], t.y[i] - t.y[i - P]);
          if (d < 400) a.distance += d;
        }
        if (s % 4 === 0) {
          let best = Infinity;
          for (const q of alive[side]) {
            if (q === p) continue;
            const j = s * P + q;
            if (!(t.flags[j] & FLAG_ALIVE)) continue;
            best = Math.min(best, Math.hypot(t.x[j] - t.x[i], t.y[j] - t.y[i]));
          }
          if (isFinite(best)) {
            a.mateDist += best;
            a.mateSamples++;
          }
        }
        if (s === setupSample && t.place) inc(side === TEAM_T ? a.setups.t : a.setups.ct, names[t.place[i]] ?? "");
      }
    }

    // Fights.
    const kills = r.events.filter((e) => e.type === "kill" && e.tick >= r.freezeEndTick);
    const roundKills = new Map<number, number>();
    const kast = new Set<number>(); // kill, assist, survived or traded this round
    const died = new Set<number>();
    let opened = false;
    let clutchFor: { player: number; side: number } | null = null;
    for (let ki = 0; ki < kills.length; ki++) {
      const k = kills[ki];
      if (k.type !== "kill") continue;
      const v = k.victim;
      if (v >= 0) {
        const a = aggs[v];
        a.deaths++;
        a.deathTimeSum += live(k.tick);
        const ps = placeStat(a, placeAt(v, k.tick));
        ps.deaths++;
        // Traded: a teammate killed the killer within 5 seconds.
        const traded = kills.some((o) => o.type === "kill" && o.tick > k.tick && o.tick - k.tick <= TRADE_TICKS && o.victim === k.attacker && o.attacker >= 0 && sideOf(o.attacker) === sideOf(v));
        died.add(v);
        if (traded) {
          a.tradedDeaths++;
          kast.add(v);
        }
        else ps.untradedDeaths++;
        if (!opened && k.attacker >= 0 && enemies(k.attacker, v)) {
          a.openingDeaths++;
          ps.openingDeaths++;
        }
        alive[sideOf(v)]?.delete(v);
      }
      if (enemies(k.attacker, v)) {
        const a = aggs[k.attacker];
        a.kills++;
        if (k.headshot) a.headshots++;
        const ps = placeStat(a, placeAt(k.attacker, k.tick));
        ps.kills++;
        roundKills.set(k.attacker, (roundKills.get(k.attacker) ?? 0) + 1);
        kast.add(k.attacker);
        if (!opened) {
          a.openingKills++;
          ps.openingKills++;
        }
        // Trade kill: the victim had just killed one of our teammates.
        const avenged = kills.some((o) => o.type === "kill" && o.tick < k.tick && k.tick - o.tick <= TRADE_TICKS && o.attacker === v && o.victim >= 0 && o.victim !== k.attacker && sideOf(o.victim) === sideOf(k.attacker));
        if (avenged) a.tradeKills++;
        opened = true;
      }
      if (k.assister >= 0 && enemies(k.assister, v)) {
        aggs[k.assister].assists++;
        kast.add(k.assister);
        if (k.flashAssist) aggs[k.assister].flashAssists++;
      }
      // Clutch: the first moment a side is down to one player against at least one enemy.
      if (!clutchFor) {
        for (const side of [TEAM_T, TEAM_CT]) {
          const other = side === TEAM_T ? TEAM_CT : TEAM_T;
          if (alive[side].size === 1 && alive[other].size >= 1) {
            clutchFor = { player: [...alive[side]][0], side };
            break;
          }
        }
      }
    }
    if (clutchFor) {
      aggs[clutchFor.player].clutches++;
      if (r.winner === clutchFor.side) aggs[clutchFor.player].clutchesWon++;
    }
    for (let p = 0; p < P; p++) {
      const side = sideOf(p);
      if (side !== TEAM_T && side !== TEAM_CT) continue;
      if (kast.has(p) || !died.has(p)) aggs[p].kastRounds++;
    }
    for (const [p, n] of roundKills) if (n >= 2) aggs[p].multi[Math.min(5, n) - 2]++;

    // Damage, with utility damage credited to the grenade that did it.
    const hp = new Map<number, number>();
    const nadeDmg = new Map<Grenade, number>();
    for (const e of r.events) {
      if (e.type !== "hurt") continue;
      const before = hp.get(e.victim) ?? 100;
      const real = Math.max(0, Math.min(e.damage, before - e.healthAfter));
      hp.set(e.victim, e.healthAfter);
      if (!enemies(e.attacker, e.victim)) continue;
      const a = aggs[e.attacker];
      a.damage += real;
      placeStat(a, placeAt(e.attacker, e.tick)).damage += real;
      if (!UTIL.test(e.weapon)) continue;
      a.utilDamage += real;
      placeStat(aggs[e.victim], placeAt(e.victim, e.tick)).utilTaken += real;
      const isHe = e.weapon.includes("hegrenade");
      const g = r.grenades.find((n) =>
        n.thrower === e.attacker && n.detonateTick >= 0 &&
        (isHe ? n.kind === "he" && Math.abs(e.tick - n.detonateTick) <= 8 : (n.kind === "molotov" || n.kind === "incendiary") && e.tick >= n.detonateTick - 4 && e.tick <= n.endTick + 32),
      );
      if (g) nadeDmg.set(g, (nadeDmg.get(g) ?? 0) + real);
    }

    // Utility.
    const threw = new Set<number>();
    for (const g of r.grenades) {
      const type = nadeType(g.kind);
      if (!type || g.thrower < 0 || !g.detonatePos) continue;
      if (g.pathStartTick < r.freezeEndTick - 64) continue;
      const a = aggs[g.thrower];
      threw.add(g.thrower);
      a.thrown[type]++;
      const sp = spot(a, hasPlaces ? gridPlace(g.detonatePos[0], g.detonatePos[1]) : "", type);
      sp.thrown++;
      if (type === "he" || type === "fire") {
        const d = nadeDmg.get(g) ?? 0;
        sp.damage += d;
        placeStat(a, sp.place).utilDamage += d;
        if (d === 0) {
          sp.wasted++;
          a.wastedNades++;
        }
      } else if (type === "flash") {
        let foes = 0;
        for (const e of r.events) {
          if (e.type !== "blind" || e.attacker !== g.thrower || Math.abs(e.tick - g.detonateTick) > 4 || e.victim < 0) continue;
          if (e.victim === g.thrower) continue;
          if (sideOf(e.victim) === sideOf(g.thrower)) {
            if (e.duration > 0.7) {
              sp.teamBlinded++;
              a.teamFlashed++;
            }
          } else if (e.duration > 0.7) {
            foes++;
            sp.enemiesBlinded++;
            a.enemiesFlashed++;
            a.blindSeconds += e.duration;
          }
        }
        if (foes === 0) {
          sp.wasted++;
          a.wastedNades++;
        }
      }
    }
    for (const p of threw) aggs[p].utilRounds++;

    // Bomb plants by site.
    const plant = r.events.find((e) => e.type === "bomb" && e.action === "plant");
    if (plant && plant.type === "bomb" && plant.player >= 0) {
      const site = plant.pos && hasPlaces ? gridPlace(plant.pos[0], plant.pos[1]) : placeAt(plant.player, plant.tick);
      const label = /Bombsite([A-Z])/.exec(site)?.[1] ? `${/Bombsite([A-Z])/.exec(site)![1]} Site` : prettyPlace(site);
      const list = plants.get(label) ?? [];
      list.push({ count: 1, won: r.winner === TEAM_T ? 1 : 0, team: teamOf[plant.player] });
      plants.set(label, list);
    }
  }

  const base: Base = { aggs, centers, plants, sideWins, teams, hasPlaces };
  cache.set(replay, base);
  return base;
}

function merge(aggs: Agg[]): Agg {
  const m = emptyAgg();
  for (const a of aggs) {
    for (const k of Object.keys(a) as (keyof Agg)[]) {
      const v = a[k];
      if (typeof v === "number") (m[k] as number) += v;
    }
    for (let i = 0; i < 4; i++) m.multi[i] += a.multi[i];
    for (const t of Object.keys(a.thrown) as NadeType[]) m.thrown[t] += a.thrown[t];
    for (const s of a.places.values()) {
      const d = placeStat(m, s.place);
      for (const k of Object.keys(s) as (keyof PlaceStat)[]) if (k !== "place") (d[k] as number) += s[k] as number;
    }
    for (const s of a.spots.values()) {
      const d = spot(m, s.place, s.type);
      for (const k of ["thrown", "damage", "enemiesBlinded", "teamBlinded", "wasted"] as const) d[k] += s[k];
    }
    for (const [k, v] of a.setups.t) inc(m.setups.t, k, v);
    for (const [k, v] of a.setups.ct) inc(m.setups.ct, k, v);
  }
  return m;
}

/**
 * HLTV Rating 2.0, approximated with the published regression from
 * dave.xn--tckwe/posts/reverse-engineering-hltv-rating (HLTV keeps the real formula private).
 */
export function rating2(a: { rounds: number; kills: number; deaths: number; assists: number; damage: number; kastRounds: number }) {
  const r = Math.max(1, a.rounds);
  const kpr = a.kills / r, dpr = a.deaths / r, apr = a.assists / r, adr = a.damage / r;
  const kast = (a.kastRounds / r) * 100;
  const impact = 2.13 * kpr + 0.42 * apr - 0.41;
  // The regression can dip below zero for very lopsided games; HLTV ratings never do.
  const rating = Math.max(0, 0.0073 * kast + 0.3591 * kpr - 0.5329 * dpr + 0.2372 * impact + 0.0032 * adr + 0.1587);
  return { rating, kast, impact };
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);
const top = <T,>(xs: T[], f: (x: T) => number) => [...xs].sort((a, b) => f(b) - f(a));

export function placeCenters(replay: Replay) {
  return analyze(replay).centers;
}

export function teamsForInsights(replay: Replay) {
  return analyze(replay).teams;
}

export function insightsFor(replay: Replay, scope: Scope): Insights {
  const base = analyze(replay);
  const { aggs, teams } = base;
  const players = scope.kind === "player" ? [scope.player] : scope.team === "a" ? teams.a : teams.b;
  const m = merge(players.map((p) => aggs[p]));
  const isTeam = scope.kind === "team";
  const you = isTeam ? "Your team" : "You";
  const your = isTeam ? "your team's" : "your";
  const label = isTeam ? (scope.team === "a" ? teams.nameA : teams.nameB) : replay.players[scope.player].name;
  const rounds = isTeam ? Math.max(0, ...players.map((p) => aggs[p].rounds)) : m.rounds;
  const playerRounds = Math.max(1, m.rounds);

  const places = [...m.places.values()].filter((p) => p.place);
  const spots = [...m.spots.values()].filter((s) => s.place || !base.hasPlaces);
  const P = (p: string) => prettyPlace(p);

  // Findings.
  const findings: Finding[] = [];
  const deathsAt = top(places.filter((p) => p.deaths >= 3), (p) => p.deaths - p.kills * 0.5);
  if (deathsAt[0]) {
    const d = deathsAt[0];
    findings.push({
      tone: "bad",
      title: `Danger zone: ${P(d.place)}`,
      detail: `${you} died there ${d.deaths} times for ${d.kills} kills${d.untradedDeaths ? `, and ${d.untradedDeaths} of those deaths went untraded` : ""}.`,
    });
  }
  const killsAt = top(places.filter((p) => p.kills >= 3), (p) => p.kills * 2 - p.deaths);
  if (killsAt[0]) {
    const k = killsAt[0];
    findings.push({ tone: "good", title: `Killing ground: ${P(k.place)}`, detail: `${k.kills} kills for ${k.deaths} deaths there. ${isTeam ? "Your team wins" : "You win"} fights here, so play for it.` });
  }
  const dmgSpots = top(spots.filter((s) => (s.type === "he" || s.type === "fire") && s.thrown >= 2 && s.damage > 0), (s) => s.damage / s.thrown);
  if (dmgSpots[0]) {
    const s = dmgSpots[0];
    findings.push({ tone: "good", title: `Best utility: ${s.type === "he" ? "HE" : "fire"} into ${P(s.place)}`, detail: `${s.thrown} thrown for ${s.damage} damage, ${Math.round(s.damage / s.thrown)} per grenade.` });
  }
  const wastedSpots = top(spots.filter((s) => s.wasted >= 2 && s.type !== "smoke"), (s) => s.wasted);
  if (wastedSpots[0]) {
    const s = wastedSpots[0];
    const what = s.type === "flash" ? "flashes" : s.type === "he" ? "HEs" : "molotovs";
    findings.push({
      tone: "bad",
      title: `Utility not landing: ${what} at ${P(s.place)}`,
      detail: `${s.wasted} of ${s.thrown} ${what} there ${s.type === "flash" ? "blinded no enemy" : "did no damage"}. ${s.type === "fire" ? "Fine if it was only to delay a push, otherwise try a different lineup." : "Try a different lineup or timing."}`,
    });
  }
  const nadesPerRound = (m.thrown.he + m.thrown.fire + m.thrown.flash + m.thrown.smoke) / playerRounds;
  const allNadeRates = aggs.filter((a) => a.rounds > 0).map((a) => (a.thrown.he + a.thrown.fire + a.thrown.flash + a.thrown.smoke) / a.rounds);
  const avgNadeRate = allNadeRates.reduce((s, x) => s + x, 0) / Math.max(1, allNadeRates.length);
  if (nadesPerRound < avgNadeRate * 0.75) {
    findings.push({ tone: "bad", title: "Using too little utility", detail: `${nadesPerRound.toFixed(1)} grenades per ${isTeam ? "player per " : ""}round against a lobby average of ${avgNadeRate.toFixed(1)}. Grenades left in your pocket at death are wasted money.` });
  } else if (nadesPerRound > avgNadeRate * 1.2) {
    findings.push({ tone: "good", title: "Utility heavy", detail: `${nadesPerRound.toFixed(1)} grenades per ${isTeam ? "player per " : ""}round, above the lobby average of ${avgNadeRate.toFixed(1)}.` });
  }
  if (m.teamFlashed >= 3) findings.push({ tone: "bad", title: `${m.teamFlashed} teammates flashed`, detail: `Flashes that blinded ${isTeam ? "your own players" : "your teammates"} for more than 0.7s. Call them out before throwing.` });
  const tradedPct = pct(m.tradedDeaths, m.deaths);
  if (m.deaths >= 5 && tradedPct < 35) {
    const lonely = top(places.filter((p) => p.untradedDeaths >= 2), (p) => p.untradedDeaths)[0];
    findings.push({ tone: "bad", title: "Dying alone", detail: `Only ${tradedPct}% of ${your} deaths were traded within 5 seconds${lonely ? `, worst at ${P(lonely.place)} (${lonely.untradedDeaths} untraded)` : ""}. Stay closer to a teammate.` });
  } else if (m.deaths >= 5 && tradedPct >= 55) {
    findings.push({ tone: "good", title: "Good trading", detail: `${tradedPct}% of ${your} deaths were traded within 5 seconds.` });
  }
  if (m.openingKills + m.openingDeaths >= 4) {
    const lost = top(places.filter((p) => p.openingDeaths >= 2), (p) => p.openingDeaths)[0];
    if (m.openingDeaths > m.openingKills + 1) {
      findings.push({ tone: "bad", title: `Losing opening duels (${m.openingKills}-${m.openingDeaths})`, detail: `${lost ? `Most first deaths happen at ${P(lost.place)}. ` : ""}Being first to die puts the round 4v5.` });
    } else if (m.openingKills > m.openingDeaths + 1) {
      const won = top(places.filter((p) => p.openingKills >= 2), (p) => p.openingKills)[0];
      findings.push({ tone: "good", title: `Winning opening duels (${m.openingKills}-${m.openingDeaths})`, detail: `${won ? `Most opening kills come from ${P(won.place)}.` : "Strong entries."}` });
    }
  }
  const taken = top(places.filter((p) => p.utilTaken >= 40), (p) => p.utilTaken)[0];
  if (taken) findings.push({ tone: "info", title: `Enemy utility hurts at ${P(taken.place)}`, detail: `${you} took ${taken.utilTaken} damage from enemy grenades there. Expect it, or hold it from further back.` });
  const setupCT = top([...m.setups.ct.entries()].filter(([p]) => p), ([, n]) => n)[0];
  if (setupCT && !isTeam && m.roundsCT >= 4) findings.push({ tone: "info", title: `CT setup: ${P(setupCT[0])}`, detail: `${SETUP_SECONDS}s into the round you were at ${P(setupCT[0])} in ${setupCT[1]} of ${m.roundsCT} CT rounds${setupCT[1] / m.roundsCT > 0.6 ? ". That's predictable, so mix it up" : ""}.` });
  if (m.clutches > 0) findings.push({ tone: m.clutchesWon > 0 ? "good" : "info", title: `Clutches: ${m.clutchesWon} of ${m.clutches} won`, detail: `Rounds where ${isTeam ? "a player was" : "you were"} the last one alive against at least one enemy.` });

  // Badges: lobby leaders.
  const lobby = aggs.map((a, p) => ({ a, p })).filter((x) => x.a.rounds > 0);
  const leader = (f: (a: Agg) => number, min = 1) => {
    const best = top(lobby, (x) => f(x.a))[0];
    return best && f(best.a) >= min ? best : null;
  };
  const badgeDefs: [string, (a: Agg) => number, (a: Agg) => string, number][] = [
    ["MVP", (a) => rating2(a).rating, (a) => `${rating2(a).rating.toFixed(2)} rating`, 0.01],
    ["Entry fragger", (a) => a.openingKills, (a) => `${a.openingKills} opening kills`, 2],
    ["Utility king", (a) => a.utilDamage, (a) => `${a.utilDamage} utility damage`, 50],
    ["Flash master", (a) => a.enemiesFlashed, (a) => `${a.enemiesFlashed} enemies flashed`, 3],
    ["Headhunter", (a) => (a.kills >= 5 ? a.headshots / a.kills : 0), (a) => `${pct(a.headshots, a.kills)}% headshots`, 0.01],
    ["Lurker", (a) => (a.mateSamples ? a.mateDist / a.mateSamples : 0), (a) => `${Math.round(a.mateDist / Math.max(1, a.mateSamples))}u from the nearest teammate`, 1],
    ["Clutch minister", (a) => a.clutchesWon, (a) => `${a.clutchesWon} clutches won`, 1],
    ["Trader", (a) => a.tradeKills, (a) => `${a.tradeKills} trade kills`, 2],
    ["Marathon", (a) => a.distance / Math.max(1, a.rounds), (a) => `${Math.round(a.distance / Math.max(1, a.rounds) / 52.5)}m run per round`, 1],
    ["Survivor", (a) => (a.rounds ? 1 - a.deaths / a.rounds : 0), (a) => `alive at the end of ${pct(a.rounds - a.deaths, a.rounds)}% of rounds`, 0.01],
  ];
  const badges: Badge[] = [];
  for (const [name, f, detail, min] of badgeDefs) {
    const l = leader(f, min);
    if (l && players.includes(l.p)) badges.push({ name, detail: detail(l.a), player: l.p });
  }

  const rows: PlayerRow[] = players.map((p) => {
    const a = aggs[p];
    return {
      player: p,
      name: replay.players[p].name,
      kills: a.kills,
      deaths: a.deaths,
      adr: Math.round(a.damage / Math.max(1, a.rounds)),
      ...rating2(a),
      openingKills: a.openingKills,
      openingDeaths: a.openingDeaths,
      tradedPct: pct(a.tradedDeaths, a.deaths),
      utilDamage: a.utilDamage,
      enemiesFlashed: a.enemiesFlashed,
    };
  });

  const teamKey = scope.kind === "team" ? scope.team : (teams.a.includes(scope.player) ? "a" : "b");
  const plants = [...base.plants.entries()]
    .map(([site, list]) => {
      const mine = list.filter((x) => x.team === teamKey);
      return { site, count: mine.length, won: mine.reduce((s, x) => s + x.won, 0) };
    })
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count);

  return {
    label,
    players,
    rating: rows.reduce((s, r) => s + r.rating, 0) / Math.max(1, rows.length),
    kast: rows.reduce((s, r) => s + r.kast, 0) / Math.max(1, rows.length),
    impact: rows.reduce((s, r) => s + r.impact, 0) / Math.max(1, rows.length),
    hasPlaces: base.hasPlaces,
    rounds,
    kills: m.kills,
    deaths: m.deaths,
    assists: m.assists,
    adr: Math.round(m.damage / playerRounds),
    hsPct: pct(m.headshots, m.kills),
    openingKills: m.openingKills,
    openingDeaths: m.openingDeaths,
    tradedPct,
    tradeKills: m.tradeKills,
    clutches: m.clutches,
    clutchesWon: m.clutchesWon,
    multi: m.multi,
    utilDamage: m.utilDamage,
    utilPerRound: Math.round(m.utilDamage / playerRounds),
    nadesPerRound,
    enemiesFlashed: m.enemiesFlashed,
    flashAssists: m.flashAssists,
    teamFlashed: m.teamFlashed,
    thrown: m.thrown,
    wastedNades: m.wastedNades,
    avgDeathTime: m.deaths ? m.deathTimeSum / m.deaths : 0,
    places: places.sort((a, b) => b.kills + b.deaths - (a.kills + a.deaths)),
    spots: spots.sort((a, b) => b.thrown - a.thrown),
    setups: {
      t: top([...m.setups.t.entries()].filter(([p]) => p), ([, n]) => n).slice(0, 4),
      ct: top([...m.setups.ct.entries()].filter(([p]) => p), ([, n]) => n).slice(0, 4),
      roundsT: isTeam ? m.roundsT : m.roundsT,
      roundsCT: m.roundsCT,
    },
    findings,
    badges,
    rows,
    plants,
    sideWins: base.sideWins[teamKey],
  };
}
