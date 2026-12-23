// Demo -> the small match model the highlight finder needs, read with demoparser2 (MIT).
// Results are cached in cache/ as JSON, keyed by the demo's name, size and date.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DATA } from "./config.ts";
import { sandboxHeader, sandboxMatch } from "./parser/sandbox.ts";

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

function cacheFile(demoPath: string): string {
  const st = fs.statSync(demoPath);
  const key = createHash("sha1").update(`${path.basename(demoPath)}|${st.size}|${st.mtimeMs}|${MODEL_VERSION}`).digest("hex").slice(0, 16);
  return path.join(DATA, "cache", `${key}.match.json`);
}

/** A demo still being downloaded may be too small to pass to the parser. */
const MIN_DEMO_BYTES = 16;

export async function readMatch(demoPath: string): Promise<Match> {
  if (fs.statSync(demoPath).size < MIN_DEMO_BYTES) throw new Error("This demo is empty or not finished downloading.");
  return { ...(await sandboxMatch(demoPath)), version: MODEL_VERSION, source: path.basename(demoPath) };
}

const headerMaps = new Map<string, Promise<string>>();

// Each header is read in its own process: a few at a time, however many demos there are.
const MAX_HEADERS = 4;
let reading = 0;
const waiting: (() => void)[] = [];

async function headerMap(demoPath: string): Promise<string> {
  if (reading >= MAX_HEADERS) await new Promise<void>((resolve) => waiting.push(resolve));
  else reading++;
  try {
    return await sandboxHeader(demoPath);
  } catch {
    return "";
  } finally {
    // The place goes straight to the next one waiting.
    const next = waiting.shift();
    if (next) next();
    else reading--;
  }
}

/** The demo's map, from its header only (fast); remembered per file version. */
export function demoMap(demoPath: string, size: number, mtime: number): Promise<string> {
  const key = `${demoPath}|${size}|${mtime}`;
  let map = headerMaps.get(key);
  if (map === undefined) {
    map = size < MIN_DEMO_BYTES ? Promise.resolve("") : headerMap(demoPath);
    headerMaps.set(key, map);
  }
  return map;
}

const parsing = new Map<string, Promise<Match>>();

/** The demo's match, from the cache or parsed now. Asking twice at once parses it once. */
export function parseDemo(demoPath: string, log: (s: string) => void = () => {}): Promise<Match> {
  const file = cacheFile(demoPath);
  let match = parsing.get(file);
  if (!match) {
    match = cachedMatch(demoPath, file, log).finally(() => parsing.delete(file));
    parsing.set(file, match);
  }
  return match;
}

async function cachedMatch(demoPath: string, file: string, log: (s: string) => void): Promise<Match> {
  if (fs.existsSync(file)) {
    const m = JSON.parse(fs.readFileSync(file, "utf8")) as Match;
    if (m.version === MODEL_VERSION) return m;
  }
  const t0 = performance.now();
  const match = await readMatch(demoPath);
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
