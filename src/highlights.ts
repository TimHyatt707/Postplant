// Finds clip-worthy moments in a parsed match and turns them into clips made of tick ranges.
import type { Config } from "./config.ts";
import type { Match, Round } from "./parse.ts";

export type HighlightKind = "multikill" | "clutch" | "special" | "kill" | "lowlight" | "custom";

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
  /** Has the player's kill that won the round (round-win music plays after it). */
  roundWin?: boolean;
}

interface Moment {
  kind: HighlightKind;
  ticks: number[];
  tags: string[];
  score: number;
  /** A burst of kills: its own clip, unless a clutch is going on at the time. */
  quick?: boolean;
}

/** Runs of kills where each comes at most `gap` ticks after the one before. */
export function killBursts<K extends { tick: number }>(kills: K[], gap: number): K[][] {
  const out: K[][] = [];
  for (const k of [...kills].sort((a, b) => a.tick - b.tick)) {
    const run = out.at(-1);
    if (run && k.tick - run.at(-1)!.tick <= gap) run.push(k);
    else out.push([k]);
  }
  return out;
}

const SNIPERS = new Set(["awp", "ssg08", "scar20", "g3sg1"]);
const isKnife = (w: string) => w.startsWith("knife") || w === "bayonet";

function momentsFor(r: Round, p: string, cfg: Config, tickRate: number): Moment[] {
  const inc = cfg.include;
  const myTeam = r.teams[p];
  if (!myTeam) return [];
  const enemyKills = r.kills.filter((k) => k.attacker === p && k.victim !== p && k.victimTeam !== myTeam);
  const out: Moment[] = [];

  // Multi-kill: over the whole round, else each burst of kills close together.
  const multiKill = (kills: typeof enemyKills, quick: boolean) => {
    const n = kills.length;
    const hs = kills.filter((k) => k.headshot).length;
    const tags = [n >= 5 ? "ace" : `${n}k`];
    if (hs === n) tags.push("all headshots");
    out.push({ kind: "multikill", ticks: kills.map((k) => k.tick), tags, score: n * n * 10 + hs, quick });
  };
  if (inc.multiKills && enemyKills.length >= inc.minMultiKill) multiKill(enemyKills, false);
  else if (inc.quickKills) {
    for (const burst of killBursts(enemyKills, inc.quickKillSec * tickRate)) if (burst.length >= inc.minQuickKill) multiKill(burst, true);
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
  const span = (g: Moment[]) => {
    const ticks = g.flatMap((m) => m.ticks);
    return { lo: Math.min(...ticks), hi: Math.max(...ticks) };
  };
  // A round's multi-kill and clutch are one clip. Quick bursts stay apart, except from a clutch they're part of.
  const bigGroups: Moment[][] = [];
  const whole = big.filter((m) => !m.quick);
  if (whole.length) bigGroups.push(whole);
  for (const m of big.filter((b) => b.quick)) {
    const at = span([m]);
    const over = whole.length ? span(whole) : null;
    if (over && at.lo <= over.hi && at.hi >= over.lo) whole.unshift(m);
    else bigGroups.push([m]);
  }
  const groups: Moment[][] = [...bigGroups];
  const spans = bigGroups.map((g) => ({ first: g[0]!, ...span(g) }));
  // The round's other special kills share one clip, however far apart (buildParts cuts out the wait).
  const specials: Moment[] = [];
  for (const m of moments) {
    if (big.includes(m)) continue;
    const inside = m.kind === "lowlight" ? undefined : spans.find(({ lo, hi }) => m.ticks.every((t) => t >= lo && t <= hi));
    if (inside) {
      if (m.kind === "special") for (const t of m.tags) if (!inside.first.tags.includes(t)) inside.first.tags.push(t);
      continue;
    }
    // A kill already in a special-kill clip needs no clip of its own.
    if (m.kind === "kill" && moments.some((o) => o.kind === "special" && o.ticks[0] === m.ticks[0])) continue;
    if (m.kind === "special") {
      if (!specials.length) groups.push(specials);
      specials.push(m);
    } else groups.push([m]);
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

/** The kill that ended the round by wiping out the other team, if the round ended that way. */
export function roundWinningKill(r: Round, tickRate: number): Round["kills"][number] | null {
  if (r.endTick <= 0 || !r.winner) return null;
  const last = r.kills.filter((k) => k.tick <= r.endTick).at(-1);
  // The round ends on the tick of the last death (allow a moment); a later defuse or timeout ends it otherwise.
  if (!last || !last.attacker || last.attackerTeam !== r.winner || last.victimTeam === r.winner || r.endTick - last.tick > 2 * tickRate) return null;
  return last;
}

/** Seconds kept after a round-winning kill so the MVP anthem plays out (up to the next round). */
const PLAY_OUT_SEC = 10;

export function findClips(match: Match, cfg: Config): Clip[] {
  const linked = match.players.some((pl) => pl.steamid === cfg.linkedSteamId);
  const subjects = cfg.clipOthers || !linked ? match.players : match.players.filter((pl) => pl.steamid === cfg.linkedSteamId);
  const clips: Clip[] = [];
  // Clips are saved under their titles, so two alike in a round (two quick 2ks) get a number.
  const titles = new Map<string, number>();
  const unique = (title: string) => {
    const n = (titles.get(title) ?? 0) + 1;
    titles.set(title, n);
    return n > 1 ? `${title} (${n})` : title;
  };
  for (const r of match.rounds) {
    for (const pl of subjects) {
      for (const group of mergeMoments(momentsFor(r, pl.steamid, cfg, match.tickRate))) {
        const kinds = [...new Set(group.map((m) => m.kind))];
        // Several special kills in one clip: say how many, and don't take it for a clip of just the first.
        const together = group.length > 1 && kinds.length === 1 && kinds[0] === "special" ? group.length : 0;
        const tags = [...new Set([...(together ? [`${together}k`] : []), ...group.flatMap((m) => m.tags)])];
        const ticks = group.flatMap((m) => m.ticks).sort((a, b) => a - b);
        const win = roundWinningKill(r, match.tickRate);
        const roundWin = !!win && win.attacker === pl.steamid && ticks.includes(win.tick);
        const parts = buildParts(ticks, r, match.tickRate, cfg);
        if (roundWin && cfg.record.musicRoundWin) {
          const last = parts.at(-1)!;
          last.endTick = Math.max(last.endTick, Math.min(r.lastTick, r.endTick + PLAY_OUT_SEC * match.tickRate));
        }
        clips.push({
          id: `r${r.number}-${pl.steamid}-${kinds.join("+")}-${ticks[0]}${together ? `x${together}` : ""}`,
          steamid: pl.steamid,
          player: pl.name,
          spec: (r.slots[pl.steamid] ?? -1) + 1,
          linked: pl.steamid === cfg.linkedSteamId,
          round: r.number,
          kinds,
          tags,
          title: unique(`R${r.number} ${pl.name} ${tags.join(", ")}`),
          score: group.reduce((s, m) => s + m.score, 0),
          parts,
          keyTicks: ticks,
          roundWin,
        });
      }
    }
  }
  return clips;
}

/** A clip set by hand on the timeline: a highlight with its times changed, or a new one around any kill or death. */
export interface ClipEdit {
  /** The highlight it was made from, if any. */
  base?: string;
  steamid: string;
  round: number;
  parts: ClipPart[];
  /** Short tags for the title of a new clip ("kill", "death", the weapon). */
  tags?: string[];
  /** Clips combined into one: the kinds they had. */
  kinds?: HighlightKind[];
}

const KINDS: HighlightKind[] = ["multikill", "clutch", "special", "kill", "lowlight", "custom"];
const MAX_EDIT_SECONDS = 180;
const MAX_EDIT_PARTS = 8;

const clock = (ticks: number, tickRate: number) => {
  const s = Math.max(0, Math.round(ticks / tickRate));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Checks an edit against the match and turns it into a clip; throws a readable error when it doesn't fit. */
export function editedClip(match: Match, cfg: Config, e: ClipEdit, base?: Clip): Clip {
  const r = match.rounds.find((x) => x.number === e.round);
  if (!r) throw new Error(`Round ${e.round} isn't in this demo.`);
  const pl = match.players.find((p) => p.steamid === e.steamid);
  if (!pl) throw new Error("That player isn't in this demo.");
  if (!Array.isArray(e.parts) || !e.parts.length || e.parts.length > MAX_EDIT_PARTS) throw new Error(`A clip needs 1 to ${MAX_EDIT_PARTS} parts.`);
  const parts = e.parts.map((p) => ({ startTick: Math.round(Number(p.startTick)), endTick: Math.round(Number(p.endTick)) })).sort((a, b) => a.startTick - b.startTick);
  let total = 0;
  for (const [i, p] of parts.entries()) {
    if (!Number.isFinite(p.startTick) || !Number.isFinite(p.endTick)) throw new Error("A clip time isn't a number.");
    if (p.startTick < r.startTick || p.endTick > r.lastTick) throw new Error(`Round ${r.number}: a part goes outside the round.`);
    if (p.endTick - p.startTick < match.tickRate) throw new Error(`Round ${r.number}: each part must be at least a second long.`);
    if (i && p.startTick < parts[i - 1]!.endTick) throw new Error(`Round ${r.number}: parts overlap.`);
    total += (p.endTick - p.startTick) / match.tickRate;
  }
  if (total > MAX_EDIT_SECONDS) throw new Error(`A clip can be at most ${MAX_EDIT_SECONDS / 60} minutes long.`);
  const zero = r.freezeEndTick > 0 ? r.freezeEndTick : r.startTick;
  const span = `${clock(parts[0]!.startTick - zero, match.tickRate)}–${clock(parts.at(-1)!.endTick - zero, match.tickRate)}`;
  const tags = base ? base.tags : (e.tags ?? []).map(String).filter((t) => /^[\w .+-]{1,24}$/.test(t)).slice(0, 8);
  const combined = base || !Array.isArray(e.kinds) ? [] : KINDS.filter((k) => e.kinds!.includes(k));
  return {
    id: `${base?.id ?? `r${r.number}-${pl.steamid}-${combined.length ? "combined" : "custom"}`}-t${parts[0]!.startTick}-${parts.at(-1)!.endTick}`,
    steamid: pl.steamid,
    player: pl.name,
    spec: (r.slots[pl.steamid] ?? -1) + 1,
    linked: pl.steamid === cfg.linkedSteamId,
    round: r.number,
    kinds: base ? base.kinds : combined.length ? combined : ["custom"],
    tags,
    // The times keep a trimmed clip from replacing the automatic one of the same name.
    title: base ? `${base.title} (${span})` : `R${r.number} ${pl.name} ${tags.length ? tags.join(", ") + " " : ""}(${span})`,
    score: base?.score ?? 0,
    parts,
    keyTicks: base?.keyTicks ?? [],
    // A hand-made clip counts when it shows the player's round-winning kill.
    roundWin: base?.roundWin ?? (() => {
      const win = roundWinningKill(r, match.tickRate);
      return !!win && win.attacker === pl.steamid && parts.some((p) => p.startTick <= win.tick && win.tick <= p.endTick);
    })(),
  };
}
