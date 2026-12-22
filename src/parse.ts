// Demo -> the small match model the highlight finder needs, read with demoparser2 (MIT).
// Results are cached in cache/ as JSON, keyed by the demo's name, size and date.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { DATA } from "./config.ts";

const require = createRequire(import.meta.url);
const dp = require("@laihoe/demoparser2") as {
  parseHeader(file: string): Record<string, string>;
  parseEvents(file: string, events: string[], playerProps?: string[], otherProps?: string[]): Record<string, unknown>[];
  parseTicks(file: string, props: string[], ticks?: number[]): Record<string, unknown>[];
};

export const TEAM_T = 2;
export const TEAM_CT = 3;
/** Bump when the model changes, so old cache files are parsed again. */
const MODEL_VERSION = 1;

export interface Player {
  steamid: string;
  name: string;
}

export interface Kill {
  tick: number;
  /** Null for the world (falls, bomb). */
  attacker: string | null;
  victim: string;
  attackerTeam: number;
  victimTeam: number;
  weapon: string;
  headshot: boolean;
  wallbang: boolean;
  throughSmoke: boolean;
  noscope: boolean;
  attackerBlind: boolean;
  /** Seconds of flash the victim had left. */
  victimFlash: number;
}

export interface Round {
  number: number;
  startTick: number;
  freezeEndTick: number;
  /** round_end tick, or -1 if the demo stops before it. */
  endTick: number;
  /** Last tick of the round (the next round's start, or the end of the demo). */
  lastTick: number;
  winner: number;
  reason: string;
  kills: Kill[];
  defuses: { tick: number; steamid: string }[];
  /** At the end of freeze time: team, alive, and the game's player slot (spec_player takes slot + 1). */
  teams: Record<string, number>;
  alive: string[];
  slots: Record<string, number>;
}

export interface Match {
  version: number;
  map: string;
  tickRate: number;
  source: string;
  players: Player[];
  rounds: Round[];
}

const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0));
const str = (v: unknown) => (v == null ? "" : String(v));
const teamOf = (v: unknown) => (v === "T" ? TEAM_T : v === "CT" ? TEAM_CT : num(v));

function cacheFile(demoPath: string): string {
  const st = fs.statSync(demoPath);
  const key = createHash("sha1").update(`${path.basename(demoPath)}|${st.size}|${st.mtimeMs}|${MODEL_VERSION}`).digest("hex").slice(0, 16);
  return path.join(DATA, "cache", `${key}.match.json`);
}

/** Smaller files (an empty one, say, as a download starts) crash the parser, and Postplant with it, instead of failing. */
const MIN_DEMO_BYTES = 16;

export function readMatch(demoPath: string): Match {
  if (fs.statSync(demoPath).size < MIN_DEMO_BYTES) throw new Error("This demo is empty or not finished downloading.");
  const header = dp.parseHeader(demoPath);
  const events = dp.parseEvents(demoPath, ["round_start", "round_freeze_end", "round_end", "player_death", "bomb_defused"], ["team_num", "flash_duration"]);
  events.sort((a, b) => num(a.tick) - num(b.tick));
  const of = (name: string) => events.filter((e) => e.event_name === name);
  const lastTick = events.length ? num(events.at(-1)!.tick) : 0;

  // A round runs from one round_start to the next.
  const starts = of("round_start");
  const rounds: Round[] = [];
  for (const [i, s] of starts.entries()) {
    const start = num(s.tick);
    const next = i + 1 < starts.length ? num(starts[i + 1]!.tick) : lastTick + 1;
    const inRound = (e: Record<string, unknown>) => num(e.tick) >= start && num(e.tick) < next;
    const freeze = of("round_freeze_end").find(inRound);
    const end = of("round_end").find(inRound);
    rounds.push({
      number: 0,
      startTick: start,
      freezeEndTick: freeze ? num(freeze.tick) : start,
      endTick: end ? num(end.tick) : -1,
      lastTick: next - 1,
      winner: end ? teamOf(end.winner) : 0,
      reason: end ? str(end.reason) : "",
      kills: of("player_death")
        .filter(inRound)
        .map((k) => ({
          tick: num(k.tick),
          attacker: k.attacker_steamid ? str(k.attacker_steamid) : null,
          victim: str(k.user_steamid),
          attackerTeam: num(k.attacker_team_num),
          victimTeam: num(k.user_team_num),
          weapon: str(k.weapon),
          headshot: Boolean(k.headshot),
          wallbang: num(k.penetrated) > 0,
          throughSmoke: Boolean(k.thrusmoke),
          noscope: Boolean(k.noscope),
          attackerBlind: Boolean(k.attackerblind),
          victimFlash: num(k.user_flash_duration),
        })),
      defuses: of("bomb_defused")
        .filter(inRound)
        .map((d) => ({ tick: num(d.tick), steamid: str(d.user_steamid) })),
      teams: {},
      alive: [],
      slots: {},
    });
  }
  // Only rounds that were played (freeze time ended or someone died), numbered in order.
  const played = rounds.filter((r) => r.freezeEndTick > r.startTick || r.kills.length);
  played.forEach((r, i) => (r.number = i + 1));

  // Teams, alive and slots at each freeze end.
  const ticks = played.map((r) => r.freezeEndTick);
  const players = new Map<string, string>();
  if (ticks.length) {
    for (const row of dp.parseTicks(demoPath, ["team_num", "is_alive", "user_id"], ticks)) {
      const r = played[ticks.indexOf(num(row.tick))];
      const id = str(row.steamid);
      if (!r || !id || id === "0") continue;
      const team = num(row.team_num);
      if (team !== TEAM_T && team !== TEAM_CT) continue;
      r.teams[id] = team;
      r.slots[id] = num(row.user_id);
      if (row.is_alive) r.alive.push(id);
      players.set(id, str(row.name));
    }
  }
  return {
    version: MODEL_VERSION,
    map: str(header.map_name),
    tickRate: 64,
    source: path.basename(demoPath),
    players: [...players].map(([steamid, name]) => ({ steamid, name })),
    rounds: played,
  };
}

const headerMaps = new Map<string, string>();

/** The demo's map, from its header only (fast); remembered per file version. */
export function demoMap(demoPath: string, size: number, mtime: number): string {
  const key = `${demoPath}|${size}|${mtime}`;
  let map = headerMaps.get(key);
  if (map === undefined) {
    try {
      map = size < MIN_DEMO_BYTES ? "" : str(dp.parseHeader(demoPath).map_name);
    } catch {
      map = "";
    }
    headerMaps.set(key, map);
  }
  return map;
}

export function parseDemo(demoPath: string, log: (s: string) => void = () => {}): Match {
  const file = cacheFile(demoPath);
  if (fs.existsSync(file)) {
    const m = JSON.parse(fs.readFileSync(file, "utf8")) as Match;
    if (m.version === MODEL_VERSION) return m;
  }
  const t0 = performance.now();
  const match = readMatch(demoPath);
  log(`parsed ${match.source} in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(match));
  return match;
}

/**
 * When the match was played (ms): from CS2's .dem.info next to a matchmaking demo (its match
 * start time), else from a match bot name (2026-12-20_0508_<matchid>.dem, UTC), else the file's
 * date, which is only when it was downloaded or copied.
 */
export function demoPlayedAt(demoPath: string, mtime: number): number {
  try {
    const b = fs.readFileSync(`${demoPath}.info`);
    // CDataGCCStrike15_v2_MatchInfo: field 2 is matchtime (unix seconds, varint).
    let i = 0;
    const varint = (): number => {
      let r = 0;
      let mul = 1;
      for (;;) {
        const x = b[i++];
        if (x === undefined) throw new Error("short");
        r += (x & 127) * mul;
        mul *= 128;
        if (!(x & 128)) return r;
      }
    };
    while (i < b.length) {
      const tag = varint();
      const field = Math.floor(tag / 8);
      const type = tag % 8;
      if (type === 0) {
        const v = varint();
        if (field === 2 && v > 1e9) return v * 1000;
      } else if (type === 2) i += varint();
      else if (type === 1) i += 8;
      else if (type === 5) i += 4;
      else break;
    }
  } catch {
    // no .info: try the name
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})_\d+\.dem$/i.exec(path.basename(demoPath));
  if (m) return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  return mtime;
}
