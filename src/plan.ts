// Demo -> the list of clips to record.
import path from "node:path";
import type { Config } from "./config.ts";
import { parseDemo } from "./parse.ts";
import { findClips, type Clip } from "./highlights.ts";
import type { PlanFile } from "./record.ts";
import type { Replay } from "./replay-types.ts";

export interface PlanOptions {
  /** Players to focus on, each clipped as the linked account would be. Default: cfg.linkedSteamId. */
  focus?: string[];
  /** Keep the best N per focused player (linked first); 0 = all. */
  max?: number;
  round?: number;
}

export interface BuiltPlan extends PlanFile {
  replay: Replay;
  linkedSteamId: string;
}

export async function buildPlan(demo: string, cfg: Config, opts: PlanOptions = {}, log: (s: string) => void = () => {}): Promise<BuiltPlan> {
  const { replay, slots } = await parseDemo(demo, cfg.viewerDir, log);
  const focus = opts.focus?.length ? opts.focus : [cfg.linkedSteamId];
  const seen = new Set<string>();
  let clips: Clip[] = [];
  for (const steamid of focus) {
    let mine = findClips(replay, { ...cfg, linkedSteamId: steamid }, slots);
    if (opts.round) mine = mine.filter((c) => c.round === opts.round);
    if (opts.max) mine = [...mine].sort((a, b) => Number(b.linked) - Number(a.linked) || b.score - a.score).slice(0, opts.max);
    for (const c of mine) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      clips.push(c);
    }
  }
  // Record in match order: the demo only has to seek forward.
  clips = clips.sort((a, b) => a.parts[0]!.startTick - b.parts[0]!.startTick);
  return { demo: path.resolve(demo), map: replay.meta.map, tickRate: replay.meta.tickRate, linkedSteamId: focus[0]!, clips, replay };
}
