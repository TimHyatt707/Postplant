/**
 * Turns a raw CS2 demo into a compact Replay. Runtime-agnostic: it takes an initialised
 * WASM module, so it runs in a browser worker, in Node, or (later) behind Tauri.
 */
import {
  FLAG_ALIVE,
  FLAG_DEFUSER,
  FLAG_HELMET,
  FORMAT_VERSION,
  TEAM_CT,
  TEAM_T,
  type BombAction,
  type PlayerInfo,
  type Replay,
  type ReplayEvent,
  type Round,
  type RoundTracks,
  type Team,
  type Grenade,
  type GrenadeKind,
} from "@cs2v/replay-format";

/** The subset of the WASM module's exports this file uses. */
export interface ParserWasm {
  parseHeader(file: Uint8Array): Record<string, string>;
  parseTicks(file: Uint8Array, props: string[], ticks: Int32Array | number[]): Record<string, unknown[]>;
  parseEvents(file: Uint8Array, events: string[], playerProps: string[], otherProps: string[]): GameEvent[];
  parseGrenades(file: Uint8Array): Record<string, unknown[]>;
}

type GameEvent = Record<string, unknown> & { tick: number; event_name: string };

export type ParseStage = "header" | "positions" | "events" | "grenades" | "duels" | "building";

export interface BuildOptions {
  source?: string;
  parserRev?: string;
  /** Sample every Nth tick. 4 at 64 tick = 16 Hz. */
  sampleStride?: number;
  onStage?: (stage: ParseStage) => void;
  /** Called when an optional pass (duel data) fails; the replay is still built without it. */
  onOptionalFailure?: (pass: "shots" | "spotting", error: unknown) => void;
}

const TICK_PROPS = [
  "X",
  "Y",
  "Z",
  "yaw",
  "health",
  "armor_value",
  "has_helmet",
  "has_defuser",
  "balance",
  "active_weapon_name",
  "team_num",
  "is_alive",
  "flash_duration",
  "name",
  "team_clan_name",
  "last_place_name",
  "current_equip_value",
  "inventory",
];

/**
 * The shooter's state on every weapon_fire, for the duel analyzer. Read in its own optional
 * pass after everything else, so a demo still loads if demoparser2 can't provide these.
 */
const SHOT_PROPS = [
  "velocity_X",
  "velocity_Y",
  "velocity_Z",
  "pitch",
  "yaw",
  "is_airborne",
  "ducking",
  "duck_amount",
  "is_walking",
  "is_scoped",
  "shots_fired",
  "accuracy_penalty",
];

/** Who had whom spotted, read in its own optional pass at the same ticks as the positions. */
const SPOT_PROPS = ["approximate_spotted_by"];

const EVENTS = [
  "round_start",
  "round_freeze_end",
  "round_end",
  "begin_new_match",
  "round_announce_match_start",
  "player_death",
  "player_hurt",
  "weapon_fire",
  "bomb_pickup",
  "bomb_dropped",
  "bomb_planted",
  "bomb_defused",
  "bomb_exploded",
  "player_blind",
  "smokegrenade_detonate",
  "smokegrenade_expired",
  "flashbang_detonate",
  "hegrenade_detonate",
  "inferno_startburn",
  "inferno_expire",
  "decoy_started",
  "decoy_detonate",
];

/** Upper bound on demo length in ticks (2.5 hours at 64 tick). */
const MAX_TICKS = 64 * 60 * 150;

export function buildReplay(wasm: ParserWasm, demo: Uint8Array, opts: BuildOptions = {}): Replay {
  const stride = opts.sampleStride ?? 4;
  opts.onStage?.("header");
  const header = wasm.parseHeader(demo);

  opts.onStage?.("positions");
  const wanted = new Int32Array(MAX_TICKS / stride);
  for (let i = 0; i < wanted.length; i++) wanted[i] = i * stride;
  const cols = wasm.parseTicks(demo, TICK_PROPS, wanted);

  opts.onStage?.("events");
  const events = wasm.parseEvents(demo, EVENTS, ["X", "Y", "Z"], ["total_rounds_played"]);
  events.sort((a, b) => a.tick - b.tick);

  opts.onStage?.("grenades");
  const nades = wasm.parseGrenades(demo);

  // Optional duel data: each pass may fail on its own without breaking the replay.
  opts.onStage?.("duels");
  let shots: GameEvent[] | null = null;
  try {
    shots = wasm.parseEvents(demo, ["weapon_fire"], SHOT_PROPS, []);
  } catch (e) {
    opts.onOptionalFailure?.("shots", e);
  }
  // Spotting at the 16 Hz grid for the whole match, plus every tick in the 4 s before each
  // bullet hit or kill, so reaction times aren't limited to 16 Hz.
  const fine = fightTicks(events, stride);
  const spotTicks = new Int32Array([...new Set([...wanted, ...fine])].sort((a, b) => a - b));
  let spots: Record<string, unknown[]> | null = null;
  try {
    spots = wasm.parseTicks(demo, SPOT_PROPS, spotTicks);
  } catch (e) {
    opts.onOptionalFailure?.("spotting", e);
  }

  opts.onStage?.("building");
  return assemble(header, cols, events, nades, stride, opts, shots, spots, new Set(fine));
}

function assemble(
  header: Record<string, string>,
  cols: Record<string, unknown[]>,
  events: GameEvent[],
  nadeCols: Record<string, unknown[]>,
  stride: number,
  opts: BuildOptions,
  shots: GameEvent[] | null = null,
  spots: Record<string, unknown[]> | null = null,
  fineTicks: Set<number> = new Set(),
): Replay {
  const col = <T>(name: string) => (cols[name] ?? []) as T[];
  const tickCol = col<number>("tick");
  const steamCol = col<string>("steamid");
  const teamCol = col<number>("team_num");
  const nameCol = col<string>("name");
  const rowCount = tickCol.length;
  const lastTick = rowCount ? tickCol[rowCount - 1] : 0;

  // Players: anyone who was ever on T or CT, ordered by their first team then name.
  const playerIndex = new Map<string, number>();
  const players: (PlayerInfo & { firstTeam: number })[] = [];
  for (let i = 0; i < rowCount; i++) {
    const team = teamCol[i];
    const sid = String(steamCol[i]);
    if ((team !== TEAM_T && team !== TEAM_CT) || sid === "0") continue;
    let idx = playerIndex.get(sid);
    if (idx === undefined) {
      idx = players.length;
      playerIndex.set(sid, idx);
      players.push({ steamid: sid, name: nameCol[i] ?? sid, firstTeam: team });
    } else {
      players[idx].name = nameCol[i] ?? players[idx].name;
    }
  }
  const order = players
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.firstTeam - b.p.firstTeam || a.p.name.localeCompare(b.p.name));
  const remap = new Map<number, number>();
  order.forEach((o, newIdx) => remap.set(o.i, newIdx));
  const finalPlayers: PlayerInfo[] = order.map((o) => ({ steamid: o.p.steamid, name: o.p.name }));
  for (const [sid, old] of playerIndex) playerIndex.set(sid, remap.get(old)!);
  const P = finalPlayers.length;
  const pidx = (sid: unknown) => (sid == null || sid === "" ? -1 : (playerIndex.get(String(sid)) ?? -1));

  // Rows grouped by tick (rows arrive sorted by tick).
  const rowsByTick = new Map<number, [number, number]>();
  for (let i = 0; i < rowCount; ) {
    const t = tickCol[i];
    let j = i;
    while (j < rowCount && tickCol[j] === t) j++;
    rowsByTick.set(t, [i, j]);
    i = j;
  }

  // Weapon table.
  const weapons = [""];
  const weaponIdx = new Map<string, number>([["", 0]]);
  const weaponId = (name: unknown) => {
    const n = name == null ? "" : String(name);
    let id = weaponIdx.get(n);
    if (id === undefined) {
      id = weapons.length;
      if (id > 255) return 0;
      weapons.push(n);
      weaponIdx.set(n, id);
    }
    return id;
  };

  // Inventory table: each distinct list of carried items, as weapon ids.
  const inventories: number[][] = [[]];
  const inventoryIdx = new Map<string, number>([["", 0]]);
  const inventoryId = (items: unknown) => {
    if (!Array.isArray(items) || items.length === 0) return 0;
    const ids = items.map(weaponId);
    const key = ids.join(",");
    let id = inventoryIdx.get(key);
    if (id === undefined) {
      id = inventories.length;
      if (id > 65535) return 0;
      inventories.push(ids);
      inventoryIdx.set(key, id);
    }
    return id;
  };

  // Callout table.
  const places = [""];
  const placeIdx = new Map<string, number>([["", 0]]);
  const placeId = (name: unknown) => {
    const n = name == null ? "" : String(name);
    let id = placeIdx.get(n);
    if (id === undefined) {
      id = places.length;
      if (id > 255) return 0;
      places.push(n);
      placeIdx.set(n, id);
    }
    return id;
  };

  const rounds = findRounds(events, lastTick);
  const allGrenades = buildGrenades(nadeCols, events, pidx);

  const X = col<number>("X"), Y = col<number>("Y"), Z = col<number>("Z"), YAW = col<number>("yaw");
  const HP = col<number>("health"), AR = col<number>("armor_value"), HELM = col<boolean>("has_helmet");
  const KIT = col<boolean>("has_defuser"), BAL = col<number>("balance"), WEP = col<string>("active_weapon_name");
  const ALIVE = col<boolean>("is_alive"), FLASH = col<number>("flash_duration"), CLAN = col<string>("team_clan_name");
  const PLACE = col<string>("last_place_name");
  const EQUIP = col<number>("current_equip_value");
  const INV = col<unknown>("inventory");
  // Spotting rows, grouped by tick like the position rows.
  const spotTick = (spots?.tick ?? []) as number[];
  const spotSid = (spots?.steamid ?? []) as unknown[];
  const spotVal = (spots?.approximate_spotted_by ?? []) as unknown[];
  const hasSpotted = spotTick.length > 0 && spotVal.length === spotTick.length && spotSid.length === spotTick.length;
  const spotRows = new Map<number, [number, number]>();
  if (hasSpotted) {
    for (let i = 0; i < spotTick.length; ) {
      const t = spotTick[i];
      let j = i;
      while (j < spotTick.length && spotTick[j] === t) j++;
      spotRows.set(t, [i, j]);
      i = j;
    }
  }
  // Shooter state per weapon_fire, keyed by tick and steamid.
  const shotState = new Map<string, Record<string, number | boolean>[]>();
  for (const e of shots ?? []) {
    const key = `${e.tick}:${e.user_steamid}`;
    const list = shotState.get(key) ?? [];
    list.push(readShotState(e));
    shotState.set(key, list);
  }

  const outRounds: Round[] = rounds.map((r) => {
    const firstTick = Math.floor(r.startTick / stride) * stride;
    const sampleCount = Math.max(1, Math.floor((r.lastTick - firstTick) / stride) + 1);
    const n = sampleCount * P;
    const tracks: RoundTracks = {
      firstTick,
      sampleCount,
      x: new Float32Array(n),
      y: new Float32Array(n),
      z: new Float32Array(n),
      yaw: new Float32Array(n),
      health: new Uint8Array(n),
      armor: new Uint8Array(n),
      money: new Uint16Array(n),
      weapon: new Uint8Array(n),
      team: new Uint8Array(n),
      flags: new Uint8Array(n),
      flash: new Uint8Array(n),
      grenadePath: new Float32Array(0),
      place: new Uint8Array(n),
      inventory: new Uint16Array(n),
      value: new Uint16Array(n),
      ...(hasSpotted ? { spotted: new Uint32Array(n) } : {}),
    };
    let clanT = "";
    let clanCT = "";
    // Equipment value after buying: the most a player carried from the end of freeze time to 15s after.
    const equip = new Array<number>(P).fill(0);
    const buyEnd = r.freezeEndTick + 15 * 64;
    for (let s = 0; s < sampleCount; s++) {
      const range = rowsByTick.get(firstTick + s * stride);
      if (range) {
        for (let i = range[0]; i < range[1]; i++) {
          const p = playerIndex.get(String(steamCol[i]));
          const team = teamCol[i];
          if (p === undefined || (team !== TEAM_T && team !== TEAM_CT)) continue;
          const k = s * P + p;
          tracks.x[k] = X[i] ?? 0;
          tracks.y[k] = Y[i] ?? 0;
          tracks.z[k] = Z[i] ?? 0;
          tracks.yaw[k] = YAW[i] ?? 0;
          tracks.health[k] = clamp(HP[i] ?? 0, 255);
          tracks.armor[k] = clamp(AR[i] ?? 0, 255);
          tracks.money[k] = clamp(BAL[i] ?? 0, 65535);
          tracks.weapon[k] = weaponId(WEP[i]);
          tracks.place![k] = placeId(PLACE[i]);
          tracks.inventory![k] = ALIVE[i] ? inventoryId(INV[i]) : 0;
          tracks.value![k] = ALIVE[i] ? clamp(EQUIP[i] ?? 0, 65535) : 0;
          const at = firstTick + s * stride;
          if (at >= r.freezeEndTick && at <= buyEnd && ALIVE[i]) equip[p] = Math.max(equip[p], EQUIP[i] ?? 0);
          tracks.team[k] = team;
          tracks.flags[k] = (ALIVE[i] ? FLAG_ALIVE : 0) | (HELM[i] ? FLAG_HELMET : 0) | (KIT[i] ? FLAG_DEFUSER : 0);
          tracks.flash[k] = clamp(Math.round((FLASH[i] ?? 0) * 10), 255);
          // Names are read after freeze time: sides may still be swapping at round start.
          if (CLAN[i] && firstTick + s * stride >= r.freezeEndTick) {
            if (team === TEAM_T) clanT ||= CLAN[i];
            else clanCT ||= CLAN[i];
          }
        }
      }
      if (tracks.spotted) {
        const sr = spotRows.get(firstTick + s * stride);
        if (sr) {
          for (let i = sr[0]; i < sr[1]; i++) {
            const p = playerIndex.get(String(spotSid[i]));
            if (p !== undefined) tracks.spotted[s * P + p] = spottedMask(spotVal[i], pidx);
          }
        }
      }
      // A player missing from this sample keeps their previous state.
      if (s > 0) {
        for (let p = 0; p < P; p++) {
          const k = s * P + p;
          if (tracks.team[k] !== 0) continue;
          const prev = k - P;
          tracks.x[k] = tracks.x[prev];
          tracks.y[k] = tracks.y[prev];
          tracks.z[k] = tracks.z[prev];
          tracks.yaw[k] = tracks.yaw[prev];
          tracks.money[k] = tracks.money[prev];
          tracks.team[k] = tracks.team[prev];
          tracks.place![k] = tracks.place![prev];
          tracks.flags[k] = tracks.flags[prev] & ~FLAG_ALIVE;
        }
      }
    }

    // Grenades thrown this round, with their paths packed into one array.
    const mine = allGrenades.filter((g) => g.grenade.pathStartTick >= r.startTick && g.grenade.pathStartTick <= r.lastTick);
    const total = mine.reduce((s, g) => s + g.points.length, 0);
    tracks.grenadePath = new Float32Array(total);
    let off = 0;
    const grenades = mine.map((g) => {
      tracks.grenadePath.set(g.points, off);
      const out = { ...g.grenade, pathOffset: off / 3, pathCount: g.points.length / 3 };
      off += g.points.length;
      // Molotov vs incendiary share a projectile class; the thrower's side tells them apart.
      if (out.kind === "molotov" && out.thrower >= 0) {
        const s0 = Math.max(0, Math.min(sampleCount - 1, Math.floor((out.pathStartTick - firstTick) / stride)));
        if (tracks.team[s0 * P + out.thrower] === TEAM_CT) out.kind = "incendiary";
      }
      return out;
    });

    return {
      ...r,
      clanT,
      clanCT,
      equip,
      tracks,
      events: roundEvents(events, r.startTick, r.lastTick, pidx, shotState),
      ...(hasSpotted && fineTicks.size
        ? (({ windows, sight }) => (windows.length ? { sightWindows: windows, sight } : {}))(
            sightIntervals(r.freezeEndTick, r.lastTick, stride, spotRows, fineTicks, spotSid, spotVal, playerIndex, pidx),
          )
        : {}),
      grenades,
    };
  });

  fixScoresAcrossSwaps(outRounds, P, stride);

  return {
    meta: {
      formatVersion: FORMAT_VERSION,
      map: header.map_name ?? "unknown",
      tickRate: 64,
      sampleStride: stride,
      patchVersion: header.patch_version ?? "",
      parserRev: opts.parserRev ?? "",
      source: opts.source ?? "",
      serverName: header.server_name ?? "",
      parsedAt: new Date().toISOString(),
    },
    players: finalPlayers,
    weapons,
    places,
    inventories,
    rounds: outRounds,
  };
}

interface RoundSkeleton {
  number: number;
  startTick: number;
  freezeEndTick: number;
  endTick: number;
  lastTick: number;
  winner: Team | 0;
  reason: string;
  scoreT: number;
  scoreCT: number;
}

/**
 * Rounds are anchored on round_freeze_end. Warm-up and anything before the last match
 * (re)start is dropped; a round replayed after a backup restore replaces the earlier copy.
 */
function findRounds(events: GameEvent[], lastTick: number): RoundSkeleton[] {
  let matchStart = 0;
  for (const e of events) {
    if (e.event_name === "begin_new_match" || e.event_name === "round_announce_match_start") {
      // The round_start just before the announcement belongs to the first live round.
      matchStart = e.tick;
    }
  }
  const starts = events.filter((e) => e.event_name === "round_start").map((e) => e.tick);
  // The match-start announcement fires on the first live round's freeze end, so keep
  // freeze ends from that tick on.
  const freezeEnds = events.filter((e) => e.event_name === "round_freeze_end" && e.tick >= matchStart);
  const byNumber = new Map<number, RoundSkeleton>();
  for (const fe of freezeEnds) {
    const startTick = lastBefore(starts, fe.tick) ?? Math.max(0, fe.tick - 64 * 20);
    const number = Number(fe.total_rounds_played ?? 0) + 1;
    byNumber.set(number, {
      number,
      startTick,
      freezeEndTick: fe.tick,
      endTick: -1,
      lastTick,
      winner: 0,
      reason: "",
      scoreT: 0,
      scoreCT: 0,
    });
  }
  const rounds = [...byNumber.values()].sort((a, b) => a.startTick - b.startTick);
  for (let i = 0; i < rounds.length; i++) {
    const r = rounds[i];
    r.lastTick = i + 1 < rounds.length ? rounds[i + 1].startTick - 1 : lastTick;
    const end = events.find((e) => e.event_name === "round_end" && e.tick > r.freezeEndTick && e.tick <= r.lastTick);
    if (end) {
      r.endTick = end.tick;
      r.reason = String(end.reason ?? "");
      const w = end.winner;
      r.winner = w === "T" || w === TEAM_T ? TEAM_T : w === "CT" || w === TEAM_CT ? TEAM_CT : 0;
    }
  }
  return rounds;
}

const NOT_GUN = /hegrenade|inferno|molotov|incgrenade|flashbang|smokegrenade|decoy|knife|bayonet|taser|world|c4/;
const FIGHT_LOOKBACK_TICKS = 64 * 4;

/** Every tick in the few seconds before each bullet hit or kill (off the 16 Hz grid). */
function fightTicks(events: GameEvent[], stride: number): number[] {
  const out = new Set<number>();
  for (const e of events) {
    if (e.event_name !== "player_hurt" && e.event_name !== "player_death") continue;
    if (!e.attacker_steamid || e.attacker_steamid === e.user_steamid || NOT_GUN.test(String(e.weapon ?? ""))) continue;
    for (let t = Math.max(0, e.tick - FIGHT_LOOKBACK_TICKS); t <= e.tick; t++) if (t % stride !== 0) out.add(t);
  }
  return [...out];
}

/** Fight windows (runs of consecutive fine ticks) and the sighting intervals inside them, for one round. */
function sightIntervals(
  from: number,
  to: number,
  stride: number,
  spotRows: Map<number, [number, number]>,
  fineTicks: Set<number>,
  spotSid: unknown[],
  spotVal: unknown[],
  playerIndex: Map<string, number>,
  pidx: (sid: unknown) => number,
): { windows: number[]; sight: number[] } {
  const windows: number[] = [];
  const sight: number[] = [];
  let t = from;
  while (t <= to) {
    // A window is a run of ticks that were all read (fine ticks plus the grid ticks between them).
    if (!fineTicks.has(t)) {
      t++;
      continue;
    }
    // A window is a run of consecutive read ticks: the grid tick before, the fine ticks, and the
    // grid ticks between and after them.
    const start = t - 1 >= from && spotRows.has(t - 1) ? t - 1 : t;
    let end = t;
    while (end + 1 <= to && spotRows.has(end + 1) && (fineTicks.has(end) || fineTicks.has(end + 1))) end++;
    windows.push(start, end);
    const open = new Map<number, number>(); // viewer*64+target -> from tick
    for (let k = start; k <= end + 1; k++) {
      const seen = new Set<number>();
      const r = k <= end ? spotRows.get(k) : undefined;
      if (r) {
        for (let i = r[0]; i < r[1]; i++) {
          const target = playerIndex.get(String(spotSid[i]));
          if (target === undefined) continue;
          const list = spotVal[i];
          if (!Array.isArray(list)) continue;
          for (const sid of list) {
            const viewer = pidx(sid);
            if (viewer < 0) continue;
            const key = viewer * 64 + target;
            seen.add(key);
            if (!open.has(key)) open.set(key, k);
          }
        }
      }
      for (const [key, f] of [...open]) {
        if (!seen.has(key)) {
          sight.push(Math.floor(key / 64), key % 64, f, k - 1);
          open.delete(key);
        }
      }
    }
    t = end + 1;
  }
  return { windows, sight };
}

/** Bitmask of the players (index < 32) in a list of steamids. */
function spottedMask(list: unknown, pidx: (sid: unknown) => number): number {
  if (!Array.isArray(list)) return 0;
  let m = 0;
  for (const sid of list) {
    const q = pidx(sid);
    if (q >= 0 && q < 32) m |= 1 << q;
  }
  return m >>> 0;
}

/** The shooter's movement and aim at a weapon_fire, rounded to keep the replay small. */
function readShotState(e: GameEvent) {
  const num = (k: string) => (typeof e[k] === "number" && Number.isFinite(e[k]) ? (e[k] as number) : undefined);
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const out: Record<string, number | boolean> = {};
  const vx = num("user_velocity_X");
  const vy = num("user_velocity_Y");
  if (vx !== undefined && vy !== undefined) out.speed = r1(Math.hypot(vx, vy));
  const vz = num("user_velocity_Z");
  if (vz !== undefined) out.vz = r1(vz);
  const pitch = num("user_pitch");
  if (pitch !== undefined) out.pitch = r1(pitch);
  const yaw = num("user_yaw");
  if (yaw !== undefined) out.yaw = r1(yaw);
  if (typeof e.user_is_airborne === "boolean") out.air = e.user_is_airborne;
  const duckAmt = num("user_duck_amount");
  if (typeof e.user_ducking === "boolean" || duckAmt !== undefined) out.duck = !!e.user_ducking || (duckAmt ?? 0) >= 0.5;
  if (typeof e.user_is_walking === "boolean") out.walk = e.user_is_walking;
  if (typeof e.user_is_scoped === "boolean") out.scoped = e.user_is_scoped;
  const spray = num("user_shots_fired");
  if (spray !== undefined) out.spray = spray;
  const pen = num("user_accuracy_penalty");
  if (pen !== undefined) out.pen = Math.round(pen * 10000) / 10000;
  return out;
}

function roundEvents(
  events: GameEvent[],
  from: number,
  to: number,
  pidx: (sid: unknown) => number,
  shotState: Map<string, Record<string, number | boolean>[]>,
): ReplayEvent[] {
  const out: ReplayEvent[] = [];
  const pos = (e: GameEvent, who: string): [number, number, number] | null =>
    typeof e[`${who}_X`] === "number"
      ? [e[`${who}_X`] as number, e[`${who}_Y`] as number, e[`${who}_Z`] as number]
      : null;
  for (const e of events) {
    if (e.tick < from || e.tick > to) continue;
    switch (e.event_name) {
      case "player_death":
        out.push({
          type: "kill",
          tick: e.tick,
          attacker: pidx(e.attacker_steamid),
          victim: pidx(e.user_steamid),
          assister: pidx(e.assister_steamid),
          weapon: String(e.weapon ?? ""),
          headshot: !!e.headshot,
          wallbang: Number(e.penetrated ?? 0) > 0,
          throughSmoke: !!e.thrusmoke,
          noscope: !!e.noscope,
          attackerBlind: !!e.attackerblind,
          flashAssist: !!e.assistedflash,
          victimPos: pos(e, "user") ?? [0, 0, 0],
          attackerPos: pos(e, "attacker"),
        });
        break;
      case "player_hurt":
        out.push({
          type: "hurt",
          tick: e.tick,
          attacker: pidx(e.attacker_steamid),
          victim: pidx(e.user_steamid),
          damage: Number(e.dmg_health ?? 0),
          healthAfter: Number(e.health ?? 0),
          weapon: String(e.weapon ?? ""),
          ...(e.hitgroup && e.hitgroup !== "generic" ? { hitgroup: String(e.hitgroup) } : {}),
        });
        break;
      case "player_blind":
        out.push({
          type: "blind",
          tick: e.tick,
          victim: pidx(e.user_steamid),
          attacker: pidx(e.attacker_steamid),
          duration: Number(e.blind_duration ?? 0),
        });
        break;
      case "weapon_fire":
        out.push({ type: "shot", tick: e.tick, player: pidx(e.user_steamid), weapon: String(e.weapon ?? ""), ...(shotState.get(`${e.tick}:${e.user_steamid}`)?.shift() ?? {}) });
        break;
      case "bomb_pickup":
      case "bomb_dropped":
      case "bomb_planted":
      case "bomb_defused":
      case "bomb_exploded": {
        const action = BOMB_ACTIONS[e.event_name];
        out.push({
          type: "bomb",
          tick: e.tick,
          action,
          player: pidx(e.user_steamid),
          pos: pos(e, "user"),
          ...(e.site != null ? { site: Number(e.site) } : {}),
        });
        break;
      }
    }
  }
  return out;
}

const BOMB_ACTIONS: Record<string, BombAction> = {
  bomb_pickup: "pickup",
  bomb_dropped: "drop",
  bomb_planted: "plant",
  bomb_defused: "defuse",
  bomb_exploded: "explode",
};

/**
 * scoreT/scoreCT should show the score of the team currently on each side. Teams swap sides
 * at half-time and in overtime, so follow a team by its players: a team is identified by the
 * set of players that start on a side, and its wins carry over when it switches.
 */
function fixScoresAcrossSwaps(rounds: Round[], P: number, stride: number) {
  const wins = new Map<string, number>();
  for (const r of rounds) {
    const s = Math.min(r.tracks.sampleCount - 1, Math.max(0, Math.floor((r.freezeEndTick - r.tracks.firstTick) / stride)));
    const keyFor = (team: number) => {
      const ids: number[] = [];
      for (let p = 0; p < P; p++) if (r.tracks.team[s * P + p] === team) ids.push(p);
      return ids;
    };
    const tIds = keyFor(TEAM_T);
    const ctIds = keyFor(TEAM_CT);
    const teamKey = (ids: number[]) => {
      // Match to an existing team key with the most overlap (handles substitutes).
      let best = "";
      let bestOverlap = 0;
      for (const k of wins.keys()) {
        const set = new Set(k.split(",").map(Number));
        const ov = ids.filter((i) => set.has(i)).length;
        if (ov > bestOverlap) {
          bestOverlap = ov;
          best = k;
        }
      }
      if (bestOverlap * 2 >= ids.length && best) return best;
      const k = ids.join(",");
      wins.set(k, 0);
      return k;
    };
    const kT = teamKey(tIds);
    const kCT = teamKey(ctIds);
    if (r.winner === TEAM_T) wins.set(kT, (wins.get(kT) ?? 0) + 1);
    if (r.winner === TEAM_CT) wins.set(kCT, (wins.get(kCT) ?? 0) + 1);
    r.scoreT = wins.get(kT) ?? 0;
    r.scoreCT = wins.get(kCT) ?? 0;
  }
}

function lastBefore(sorted: number[], t: number): number | undefined {
  let res: number | undefined;
  for (const v of sorted) {
    if (v <= t) res = v;
    else break;
  }
  return res;
}

function clamp(v: number, max: number): number {
  return v < 0 ? 0 : v > max ? max : v;
}

const PROJECTILE_KIND: Record<string, GrenadeKind> = {
  CSmokeGrenadeProjectile: "smoke",
  CFlashbangProjectile: "flash",
  CHEGrenadeProjectile: "he",
  CMolotovProjectile: "molotov",
  CDecoyProjectile: "decoy",
};
const PATH_STRIDE = 2;

interface BuiltGrenade {
  grenade: Grenade;
  points: number[];
}

/**
 * Groups projectile rows into one flight per grenade and attaches the detonation and
 * expiry events. Entity ids get reused, so a gap of more than a second starts a new flight.
 */
function buildGrenades(cols: Record<string, unknown[]>, events: GameEvent[], pidx: (sid: unknown) => number): BuiltGrenade[] {
  const ticks = (cols.tick ?? []) as number[];
  const types = (cols.grenade_type ?? []) as string[];
  const ids = (cols.grenade_entity_id ?? []) as number[];
  const xs = (cols.x ?? []) as (number | null)[];
  const ys = (cols.y ?? []) as (number | null)[];
  const zs = (cols.z ?? []) as (number | null)[];
  const sids = (cols.steamid ?? []) as string[];

  interface Flight { kind: GrenadeKind; id: number; sid: string; first: number; last: number; pts: [number, number, number, number][] }
  const open = new Map<number, Flight>();
  const flights: Flight[] = [];
  for (let i = 0; i < ticks.length; i++) {
    const kind = PROJECTILE_KIND[types[i]];
    if (!kind || xs[i] == null) continue;
    const id = ids[i];
    const t = ticks[i];
    let f = open.get(id);
    if (!f || f.kind !== kind || t - f.last > 64) {
      f = { kind, id, sid: sids[i], first: t, last: t, pts: [] };
      open.set(id, f);
      flights.push(f);
    }
    f.last = t;
    f.pts.push([t, xs[i]!, ys[i]!, zs[i]!]);
  }

  const byName = (n: string) => events.filter((e) => e.event_name === n);
  const det: Record<GrenadeKind, GameEvent[]> = {
    smoke: byName("smokegrenade_detonate"),
    flash: byName("flashbang_detonate"),
    he: byName("hegrenade_detonate"),
    molotov: byName("inferno_startburn"),
    incendiary: [],
    decoy: byName("decoy_started"),
  };
  const smokeEnd = byName("smokegrenade_expired");
  const fireEnd = byName("inferno_expire");
  const decoyEnd = byName("decoy_detonate");
  const evPos = (e: GameEvent): [number, number, number] => [Number(e.x), Number(e.y), Number(e.z)];

  return flights.map((f) => {
    let detEv: GameEvent | undefined;
    if (f.kind === "molotov") {
      // inferno_startburn names the fire entity, not the bottle: match by time and place.
      const [, lx, ly] = f.pts[f.pts.length - 1];
      detEv = det.molotov.find((e) => e.tick >= f.first && e.tick <= f.last + 32 && Math.hypot(Number(e.x) - lx, Number(e.y) - ly) < 300);
    } else {
      detEv = det[f.kind].find((e) => Number(e.entityid) === f.id && e.tick >= f.first && e.tick <= f.last + 64);
    }
    const detonateTick = detEv ? detEv.tick : -1;
    let endTick = detonateTick;
    if (detEv) {
      const ends = f.kind === "smoke" ? smokeEnd : f.kind === "molotov" ? fireEnd : f.kind === "decoy" ? decoyEnd : [];
      const end = ends.find((e) => Number(e.entityid) === Number(detEv!.entityid) && e.tick >= detEv!.tick);
      if (end) endTick = end.tick;
      else if (f.kind === "smoke") endTick = detonateTick + 18 * 64;
      else if (f.kind === "molotov") endTick = detonateTick + 7 * 64;
    }
    // Path: from the throw until it goes off (smokes keep sitting there afterwards).
    const stop = detonateTick >= 0 ? detonateTick : f.last;
    const points: number[] = [];
    let next = f.first;
    for (const [t, x, y, z] of f.pts) {
      if (t > stop) break;
      if (t >= next) {
        points.push(x, y, z);
        next = t + PATH_STRIDE;
      }
    }
    return {
      grenade: {
        kind: f.kind,
        thrower: pidx(f.sid),
        pathOffset: 0,
        pathCount: 0,
        pathStartTick: f.first,
        pathStride: PATH_STRIDE,
        detonateTick,
        detonatePos: detEv ? evPos(detEv) : null,
        endTick,
      },
      points,
    };
  });
}
