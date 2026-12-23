// Loaded only by the Windows AppContainer launcher.
import fs from "node:fs";
import { createRequire } from "node:module";
import type { Match, Round } from "../parse.ts";

const dp = createRequire(import.meta.url)("./demoparser2.node") as {
  parseHeader(data: Buffer): Record<string, string>;
  parseEvents(data: Buffer, events: string[], playerProps?: string[]): Record<string, unknown>[];
  parseTicks(data: Buffer, props: string[], ticks?: number[]): Record<string, unknown>[];
};

const TEAM_T = 2;
const TEAM_CT = 3;

const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0));
const str = (v: unknown) => (v == null ? "" : String(v));
const teamOf = (v: unknown) => (v === "T" ? TEAM_T : v === "CT" ? TEAM_CT : num(v));

function readMatch(demo: Buffer): Omit<Match, "version" | "source"> {
  const header = dp.parseHeader(demo);
  const events = dp.parseEvents(demo, ["round_start", "round_freeze_end", "round_end", "player_death", "bomb_defused"], ["team_num", "flash_duration"]);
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
    for (const row of dp.parseTicks(demo, ["team_num", "is_alive", "user_id"], ticks)) {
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
    map: str(header.map_name),
    tickRate: 64,
    players: [...players].map(([steamid, name]) => ({ steamid, name })),
    rounds: played,
  };
}

try {
  if (process.argv[2] === "header") {
    // Source 2 puts its file header near the start. Avoid reading full demos in the library list.
    const prefix = Buffer.allocUnsafe(Math.min(1024 * 1024, fs.fstatSync(0).size));
    const length = fs.readSync(0, prefix, 0, prefix.length, null);
    process.stdout.write(JSON.stringify(str(dp.parseHeader(prefix.subarray(0, length)).map_name)));
  } else {
    process.stdout.write(JSON.stringify(readMatch(fs.readFileSync(0))));
  }
} catch (error) {
  process.stderr.write(String(error));
  process.exitCode = 1;
}
