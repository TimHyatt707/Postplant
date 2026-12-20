// Finds clip-worthy moments in a parsed replay and turns them into clips made of tick ranges.
import type { Config } from "./config.ts";
import { FLAG_ALIVE, TEAM_CT, TEAM_T, type KillEvent, type Replay, type Round } from "./replay-types.ts";

export type HighlightKind = "multikill" | "clutch" | "special" | "kill" | "lowlight";

export interface ClipPart {
  startTick: number;
  endTick: number;
}

export interface Clip {
  /** Stable within a demo, e.g. "r12-p3-multikill". */
  id: string;
  steamid: string;
  player: string;
  /** What `spec_player` takes to follow this player in the demo (slot + 1); 0 if unknown. */
  spec: number;
  /** True for the linked account. */
  linked: boolean;
  round: number;
  kinds: HighlightKind[];
  /** Short human tags: "4k", "1v3", "wallbang", "noscope AWP"... */
  tags: string[];
  title: string;
  /** Higher = better highlight; lowlights rank by how bad. */
  score: number;
  /** One part normally; several when the moments are far apart and get stitched. */
  parts: ClipPart[];
  /** Ticks of the moments the clip is about (kills, clutch start, defuse). */
  keyTicks: number[];
}

interface Moment {
  kind: HighlightKind;
  ticks: number[];
  tags: string[];
  score: number;
}

const SNIPERS = new Set(["awp", "ssg08", "scar20", "g3sg1"]);

function shortWeapon(w: string): string {
  return w.replace(/^weapon_/, "");
}

/** The player's sampled state at a tick (nearest sample at or before it). */
function sampleAt(r: Round, replay: Replay, tick: number): number {
  const s = Math.floor((tick - r.tracks.firstTick) / replay.meta.sampleStride);
  return Math.max(0, Math.min(r.tracks.sampleCount - 1, s));
}

function teamAt(r: Round, replay: Replay, player: number, tick: number): number {
  return r.tracks.team[sampleAt(r, replay, tick) * replay.players.length + player] ?? 0;
}

/** Players on each team who are alive once the freeze time ends. */
function aliveAtStart(r: Round, replay: Replay): Map<number, number> {
  const n = replay.players.length;
  const s = sampleAt(r, replay, Math.max(r.freezeEndTick, r.startTick));
  const alive = new Map<number, number>();
  for (let p = 0; p < n; p++) {
    const team = r.tracks.team[s * n + p];
    if ((team === TEAM_T || team === TEAM_CT) && r.tracks.flags[s * n + p] & FLAG_ALIVE) alive.set(p, team);
  }
  return alive;
}

function momentsFor(replay: Replay, r: Round, p: number, cfg: Config): Moment[] {
  const inc = cfg.include;
  const kills = r.events.filter((e): e is KillEvent => e.type === "kill");
  const myTeam = teamAt(r, replay, p, Math.max(r.freezeEndTick, r.startTick));
  if (myTeam !== TEAM_T && myTeam !== TEAM_CT) return [];
  const enemyKills = kills.filter((k) => k.attacker === p && k.victim >= 0 && k.victim !== p && teamAt(r, replay, k.victim, k.tick) !== myTeam);
  const out: Moment[] = [];

  // Multi-kill
  if (inc.multiKills && enemyKills.length >= inc.minMultiKill) {
    const n = enemyKills.length;
    const hs = enemyKills.filter((k) => k.headshot).length;
    const tags = [n >= 5 ? "ace" : `${n}k`];
    if (hs === n) tags.push("all headshots");
    out.push({ kind: "multikill", ticks: enemyKills.map((k) => k.tick), tags, score: n * n * 10 + hs });
  }

  // Clutch: the last one alive on a team that goes on to win, against at least minClutch enemies.
  if (inc.clutches && r.winner === myTeam) {
    const alive = aliveAtStart(r, replay);
    for (const k of kills) {
      if (!alive.has(k.victim)) continue;
      const victimTeam = alive.get(k.victim);
      alive.delete(k.victim);
      if (victimTeam !== myTeam || !alive.has(p)) continue;
      const mates = [...alive.values()].filter((t) => t === myTeam).length;
      const enemies = [...alive.values()].filter((t) => t !== myTeam).length;
      if (mates === 1 && enemies >= inc.minClutch) {
        const after = enemyKills.filter((e) => e.tick >= k.tick).map((e) => e.tick);
        const defuse = r.events.find((e) => e.type === "bomb" && e.action === "defuse" && e.player === p && e.tick >= k.tick);
        const end = r.endTick > 0 ? r.endTick : r.lastTick;
        const ticks = [k.tick, ...after, ...(defuse ? [defuse.tick] : []), end];
        out.push({ kind: "clutch", ticks, tags: [`1v${enemies}`], score: enemies * enemies * 12 + after.length * 5 });
        break;
      }
    }
  }

  // Special kills
  if (inc.specialKills) {
    for (const k of enemyKills) {
      const w = shortWeapon(k.weapon);
      const tags: string[] = [];
      if (k.wallbang) tags.push("wallbang");
      if (k.throughSmoke) tags.push("through smoke");
      if (k.noscope && SNIPERS.has(w)) tags.push("noscope");
      if (k.attackerBlind) tags.push("while blind");
      if (w === "knife" || w.startsWith("knife") || w === "bayonet") tags.push("knife kill");
      if (w === "taser") tags.push("zeus kill");
      if (tags.length) out.push({ kind: "special", ticks: [k.tick], tags: [...tags, w], score: tags.length * 15 });
    }
  }

  // Every kill (opt-in)
  if (inc.allKills) {
    for (const k of enemyKills) out.push({ kind: "kill", ticks: [k.tick], tags: [shortWeapon(k.weapon), ...(k.headshot ? ["hs"] : [])], score: 1 });
  }

  // Lowlights (opt-in): team kills, suicides/falls, dying blind, knifed or tased.
  if (inc.lowlights) {
    for (const k of kills) {
      if (k.attacker === p && k.victim >= 0 && k.victim !== p && teamAt(r, replay, k.victim, k.tick) === myTeam) {
        out.push({ kind: "lowlight", ticks: [k.tick], tags: ["team kill"], score: 30 });
      }
      if (k.victim !== p) continue;
      const w = shortWeapon(k.weapon);
      const s = sampleAt(r, replay, k.tick) * replay.players.length + p;
      const tags: string[] = [];
      if (w.includes("c4")) tags.push("caught in the bomb");
      else if (k.attacker < 0 || k.attacker === p) tags.push(w === "world" || !w ? "fell / world" : "suicide");
      if (r.tracks.flash[s] > 10) tags.push("died blind");
      if (w.startsWith("knife") || w === "bayonet") tags.push("got knifed");
      if (w === "taser") tags.push("got tased");
      if (tags.length) out.push({ kind: "lowlight", ticks: [k.tick], tags, score: tags.length * 20 });
    }
  }
  return out;
}

/** Folds smaller moments into the big ones of the same round (a wallbang inside a 4k is a tag, not its own clip). */
function mergeMoments(moments: Moment[]): Moment[][] {
  const big = moments.filter((m) => m.kind === "multikill" || m.kind === "clutch");
  const groups: Moment[][] = [];
  if (big.length) groups.push(big);
  for (const m of moments) {
    if (big.includes(m)) continue;
    if (m.kind !== "lowlight" && big.length && m.ticks.every((t) => big.some((b) => b.ticks.includes(t) || (t >= b.ticks[0]! && t <= b.ticks.at(-1)!)))) {
      big[0]!.tags.push(...m.tags.filter((t) => m.kind === "special" && !big[0]!.tags.includes(t)));
      continue;
    }
    if (m.kind === "kill") {
      // A kill already in a special-kill clip needs no clip of its own.
      if (moments.some((o) => o.kind === "special" && o.ticks[0] === m.ticks[0])) continue;
    }
    groups.push([m]);
  }
  return groups;
}

/** Splits key ticks into parts: moments further apart than the stitch gap get their own part. */
export function buildParts(ticks: number[], r: Round, tickRate: number, cfg: Config): ClipPart[] {
  const sorted = [...new Set(ticks)].sort((a, b) => a - b);
  const before = Math.round(cfg.padBeforeSec * tickRate);
  const after = Math.round(cfg.padAfterSec * tickRate);
  const gap = cfg.stitchGapSec * tickRate;
  const lo = Math.max(r.startTick, r.freezeEndTick - before);
  const hi = r.lastTick;
  const parts: ClipPart[] = [];
  let prev = -Infinity;
  for (const t of sorted) {
    const last = parts.at(-1);
    if (last && t - prev <= gap) last.endTick = Math.min(hi, t + after);
    else parts.push({ startTick: Math.max(lo, t - before), endTick: Math.min(hi, t + after) });
    prev = t;
  }
  // Padding can make neighbouring parts touch: join them.
  const joined: ClipPart[] = [];
  for (const part of parts) {
    const last = joined.at(-1);
    if (last && part.startTick <= last.endTick) last.endTick = Math.max(last.endTick, part.endTick);
    else joined.push({ ...part });
  }
  return joined;
}

export function findClips(replay: Replay, cfg: Config, slots: Record<number, Record<string, number>> = {}): Clip[] {
  const linkedIdx = replay.players.findIndex((pl) => pl.steamid === cfg.linkedSteamId);
  const subjects = cfg.clipOthers || linkedIdx < 0 ? replay.players.map((_, i) => i) : [linkedIdx];
  const clips: Clip[] = [];
  for (const r of replay.rounds) {
    for (const p of subjects) {
      const pl = replay.players[p]!;
      for (const group of mergeMoments(momentsFor(replay, r, p, cfg))) {
        const kinds = [...new Set(group.map((m) => m.kind))];
        const tags = [...new Set(group.flatMap((m) => m.tags))];
        const ticks = group.flatMap((m) => m.ticks).sort((a, b) => a - b);
        const id = `r${r.number}-p${p}-${kinds.join("+")}-${ticks[0]}`;
        clips.push({
          id,
          steamid: pl.steamid,
          player: pl.name,
          spec: (slots[r.number]?.[pl.steamid] ?? -1) + 1,
          linked: p === linkedIdx,
          round: r.number,
          kinds,
          tags,
          title: `R${r.number} ${pl.name} ${tags.join(", ")}`,
          score: group.reduce((s, m) => s + m.score, 0),
          parts: buildParts(ticks, r, replay.meta.tickRate, cfg),
          keyTicks: ticks,
        });
      }
    }
  }
  return clips;
}
