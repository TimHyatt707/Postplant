// Demo -> the list of clips to record.
import path from "node:path";
import type { Config } from "./config.ts";
import { parseDemo, type Match } from "./parse.ts";
import { findClips } from "./highlights.ts";
import type { PlanFile } from "./record.ts";

export interface PlanOptions {
  /** Keep the best N (linked account first); 0 = all. */
  max?: number;
  round?: number;
}

export interface BuiltPlan extends PlanFile {
  match: Match;
  linkedSteamId: string;
}

export async function buildPlan(demo: string, cfg: Config, opts: PlanOptions = {}, log: (s: string) => void = () => {}): Promise<BuiltPlan> {
  const match = await parseDemo(demo, log);
  let clips = findClips(match, cfg);
  if (opts.round) clips = clips.filter((c) => c.round === opts.round);
  if (opts.max) clips = [...clips].sort((a, b) => Number(b.linked) - Number(a.linked) || b.score - a.score).slice(0, opts.max);
  // Record in match order: the demo only has to seek forward.
  clips.sort((a, b) => a.parts[0]!.startTick - b.parts[0]!.startTick);
  return { demo: path.resolve(demo), map: match.map, tickRate: match.tickRate, linkedSteamId: cfg.linkedSteamId, clips, match };
}
