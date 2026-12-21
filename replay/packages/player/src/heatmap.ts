import { TEAM_CT, TEAM_T, type Replay } from "@cs2v/replay-format";
import { teamAt } from "./stats";

export type HeatKind = "kills" | "deaths";
export type HeatWho = "all" | "teamA" | "teamB" | "players";

export interface HeatFilter {
  kind: HeatKind;
  who: HeatWho;
  /** Used when who === "players". */
  players: number[];
  side: "any" | "t" | "ct";
  /** Round indexes to include; empty = all. */
  rounds: number[];
  lines: boolean;
}

export interface HeatPoint {
  /** World position of the subject (killer for kills, victim for deaths). */
  pos: [number, number, number];
  /** The other end, for drawing kill lines. */
  other: [number, number, number] | null;
  subject: number;
  side: number;
  headshot: boolean;
}

export const defaultHeatFilter: HeatFilter = { kind: "deaths", who: "all", players: [], side: "any", rounds: [], lines: false };

/** Half number for a round (0-based): regulation halves of 12, overtime halves of 3. */
function half(roundNumber: number) {
  return roundNumber <= 24 ? Math.floor((roundNumber - 1) / 12) : 2 + Math.floor((roundNumber - 25) / 3);
}

/**
 * Splits players into the two teams of the match (A starts on T), following them across
 * half-time: a player's team is their side in their first round, flipped for odd halves.
 */
export function teamsOf(replay: Replay): { a: number[]; b: number[]; nameA: string; nameB: string } {
  const P = replay.players.length;
  const group = new Array<number>(P).fill(-1);
  for (const r of replay.rounds) {
    const s = Math.max(0, Math.min(r.tracks.sampleCount - 1, Math.floor((r.freezeEndTick - r.tracks.firstTick) / replay.meta.sampleStride)));
    for (let p = 0; p < P; p++) {
      if (group[p] !== -1) continue;
      const side = r.tracks.team[s * P + p];
      if (side !== TEAM_T && side !== TEAM_CT) continue;
      group[p] = (side === TEAM_T ? 0 : 1) ^ (half(r.number) % 2);
    }
  }
  const first = replay.rounds[0];
  return {
    a: [...group.keys()].filter((p) => group[p] === 0),
    b: [...group.keys()].filter((p) => group[p] === 1),
    nameA: first?.clanT || "Team A",
    nameB: first?.clanCT || "Team B",
  };
}

export function heatPoints(replay: Replay, f: HeatFilter): HeatPoint[] {
  const teams = teamsOf(replay);
  const subjects =
    f.who === "all" ? null : new Set(f.who === "teamA" ? teams.a : f.who === "teamB" ? teams.b : f.players);
  const rounds = f.rounds.length ? new Set(f.rounds) : null;
  const out: HeatPoint[] = [];
  replay.rounds.forEach((r, ri) => {
    if (rounds && !rounds.has(ri)) return;
    for (const e of r.events) {
      if (e.type !== "kill") continue;
      const subject = f.kind === "kills" ? e.attacker : e.victim;
      if (subject < 0) continue;
      if (f.kind === "kills" && (e.attacker === e.victim || !e.attackerPos)) continue;
      if (subjects && !subjects.has(subject)) continue;
      const side = teamAt(replay, r, subject, e.tick);
      if (f.side === "t" && side !== TEAM_T) continue;
      if (f.side === "ct" && side !== TEAM_CT) continue;
      const pos = f.kind === "kills" ? e.attackerPos! : e.victimPos;
      const other = f.kind === "kills" ? e.victimPos : e.attackerPos;
      out.push({ pos, other, subject, side, headshot: e.headshot });
    }
  });
  return out;
}

/** Colour ramp for density 0..1: transparent → blue → cyan → yellow → red. */
const RAMP: [number, [number, number, number, number]][] = [
  [0, [0, 0, 0, 0]],
  [0.15, [40, 90, 255, 110]],
  [0.4, [0, 220, 255, 170]],
  [0.65, [255, 230, 0, 210]],
  [1, [255, 40, 40, 240]],
];

function ramp(v: number): [number, number, number, number] {
  for (let i = 1; i < RAMP.length; i++) {
    const [b, cb] = RAMP[i];
    if (v <= b) {
      const [a, ca] = RAMP[i - 1];
      const k = (v - a) / (b - a);
      return [0, 1, 2, 3].map((j) => ca[j] + (cb[j] - ca[j]) * k) as [number, number, number, number];
    }
  }
  return RAMP[RAMP.length - 1][1];
}

/**
 * Renders a density image for points given in radar pixels (0..width, 0..1024 at full scale).
 * Drawn at half resolution with additive radial blobs, then colourised.
 */
export function renderHeatCanvas(points: [number, number][], width: number, height: number, radius = 34): HTMLCanvasElement {
  const scale = 0.5;
  const w = Math.ceil(width * scale);
  const h = Math.ceil(height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const r = radius * scale;
  // Fewer points -> stronger blobs, so a single player's handful of deaths is still visible.
  const strength = Math.min(0.5, Math.max(0.08, 6 / Math.sqrt(points.length + 1)));
  // Plain alpha compositing: density saturates smoothly instead of clipping.
  for (const [px, py] of points) {
    const x = px * scale;
    const y = py * scale;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(0,0,0,${strength})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  let max = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > max) max = d[i];
  const norm = max > 0 ? 1 / max : 0;
  for (let i = 0; i < d.length; i += 4) {
    const v = d[i + 3] * norm;
    const [cr, cg, cb, ca] = ramp(v);
    d[i] = cr;
    d[i + 1] = cg;
    d[i + 2] = cb;
    d[i + 3] = ca;
  }
  ctx.globalCompositeOperation = "copy";
  ctx.putImageData(img, 0, 0);
  return canvas;
}

const numberCache = new WeakMap<Replay, Map<number, number>>();

/** Fixed 1–5 number per player within their team, for the whole match (follows teams across halves). */
export function playerNumbers(replay: Replay): Map<number, number> {
  let m = numberCache.get(replay);
  if (!m) {
    const { a, b } = teamsOf(replay);
    m = new Map();
    for (const team of [a, b]) [...team].sort((x, y) => x - y).forEach((p, i) => m!.set(p, i + 1));
    numberCache.set(replay, m);
  }
  return m;
}
