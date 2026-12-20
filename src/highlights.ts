// Finds clip-worthy moments in a parsed match and turns them into clips made of tick ranges.
import type { Config } from "./config.ts";
import type { Match, Round } from "./parse.ts";

export type HighlightKind = "multikill" | "clutch" | "special" | "kill" | "lowlight";

export interface ClipPart {
  startTick: number;
  endTick: number;
}

export interface Clip {
  /** Stable within a demo, e.g. "r12-765...-multikill-12345". */
  id: string;
  steamid: string;
  player: string;
  /** What `spec_player` takes to follow this player in the demo (slot + 1); 0 if unknown. */
  spec: number;
  /** True for the linked account. */
  linked: boolean;
  round: number;
  kinds: HighlightKind[];
  /** Short human tags: "4k", "1v3", "wallbang", "noscope"... */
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
const isKnife = (w: string) => w.startsWith("knife") || w === "bayonet";

function momentsFor(r: Round, p: string, cfg: Config): Moment[] {
  const inc = cfg.include;
  const myTeam = r.teams[p];
  if (!myTeam) return [];
  const enemyKills = r.kills.filter((k) => k.attacker === p && k.victim !== p && k.victimTeam !== myTeam);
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
    const alive = new Map(r.alive.map((id) => [id, r.teams[id]!]));
    for (const k of r.kills) {
      if (!alive.has(k.victim)) continue;
      const victimTeam = alive.get(k.victim);
      alive.delete(k.victim);
      if (victimTeam !== myTeam || !alive.has(p)) continue;
      const mates = [...alive.values()].filter((t) => t === myTeam).length;
      const enemies = [...alive.values()].filter((t) => t !== myTeam).length;
      if (mates === 1 && enemies >= inc.minClutch) {
        const after = enemyKills.filter((e) => e.tick >= k.tick).map((e) => e.tick);
        const defuse = r.defuses.find((d) => d.steamid === p && d.tick >= k.tick);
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
      const tags: string[] = [];
      if (k.wallbang) tags.push("wallbang");
      if (k.throughSmoke) tags.push("through smoke");
      if (k.noscope && SNIPERS.has(k.weapon)) tags.push("noscope");
      if (k.attackerBlind) tags.push("while blind");
      if (isKnife(k.weapon)) tags.push("knife kill");
      if (k.weapon === "taser") tags.push("zeus kill");
      if (tags.length) out.push({ kind: "special", ticks: [k.tick], tags: [...tags, k.weapon], score: tags.length * 15 });
    }
  }

  // Every kill (opt-in)
  if (inc.allKills) {
    for (const k of enemyKills) out.push({ kind: "kill", ticks: [k.tick], tags: [k.weapon, ...(k.headshot ? ["hs"] : [])], score: 1 });
  }

  // Lowlights (opt-in): team kills, suicides/falls, bomb, dying blind, knifed or tased.
  if (inc.lowlights) {
    for (const k of r.kills) {
      if (k.attacker === p && k.victim !== p && k.victimTeam === myTeam) {
        out.push({ kind: "lowlight", ticks: [k.tick], tags: ["team kill"], score: 30 });
      }
      if (k.victim !== p) continue;
      const w = k.weapon;
      const tags: string[] = [];
      if (w.includes("c4")) tags.push("caught in the bomb");
      else if (!k.attacker || k.attacker === p) tags.push(w === "world" || !w ? "fell / world" : "suicide");
      if (k.victimFlash > 1) tags.push("died blind");
      if (isKnife(w)) tags.push("got knifed");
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
  const first = big[0];
  const lo = Math.min(...big.flatMap((b) => b.ticks));
  const hi = Math.max(...big.flatMap((b) => b.ticks));
  for (const m of moments) {
    if (big.includes(m)) continue;
    if (first && m.kind !== "lowlight" && m.ticks.every((t) => t >= lo && t <= hi)) {
      if (m.kind === "special") for (const t of m.tags) if (!first.tags.includes(t)) first.tags.push(t);
      continue;
    }
    // A kill already in a special-kill clip needs no clip of its own.
    if (m.kind === "kill" && moments.some((o) => o.kind === "special" && o.ticks[0] === m.ticks[0])) continue;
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

export function findClips(match: Match, cfg: Config): Clip[] {
  const linked = match.players.some((pl) => pl.steamid === cfg.linkedSteamId);
  const subjects = cfg.clipOthers || !linked ? match.players : match.players.filter((pl) => pl.steamid === cfg.linkedSteamId);
  const clips: Clip[] = [];
  for (const r of match.rounds) {
    for (const pl of subjects) {
      for (const group of mergeMoments(momentsFor(r, pl.steamid, cfg))) {
        const kinds = [...new Set(group.map((m) => m.kind))];
        const tags = [...new Set(group.flatMap((m) => m.tags))];
        const ticks = group.flatMap((m) => m.ticks).sort((a, b) => a - b);
        clips.push({
          id: `r${r.number}-${pl.steamid}-${kinds.join("+")}-${ticks[0]}`,
          steamid: pl.steamid,
          player: pl.name,
          spec: (r.slots[pl.steamid] ?? -1) + 1,
          linked: pl.steamid === cfg.linkedSteamId,
          round: r.number,
          kinds,
          tags,
          title: `R${r.number} ${pl.name} ${tags.join(", ")}`,
          score: group.reduce((s, m) => s + m.score, 0),
          parts: buildParts(ticks, r, match.tickRate, cfg),
          keyTicks: ticks,
        });
      }
    }
  }
  return clips;
}
