// cs2-autoclip plan <demo> [--all-kills] [--lowlights] [--others] [--player <steamid64>] [--out plan.json]
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.ts";
import { parseDemo } from "./parse.ts";
import { findClips } from "./highlights.ts";

const args = process.argv.slice(2);
const cmd = args.shift();
const flag = (name: string) => {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
};
const option = (name: string) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};

if (cmd !== "plan") {
  console.log("usage: pnpm plan <demo.dem> [--all-kills] [--lowlights] [--others] [--player <steamid64>] [--out plan.json]");
  process.exit(cmd ? 1 : 0);
}

const cfg = loadConfig();
if (flag("--all-kills")) cfg.include.allKills = true;
if (flag("--lowlights")) cfg.include.lowlights = true;
if (flag("--others")) cfg.clipOthers = true;
cfg.linkedSteamId = option("--player") ?? cfg.linkedSteamId;
const out = option("--out");
const demo = args[0];
if (!demo || !fs.existsSync(demo)) {
  console.error(`demo not found: ${demo ?? "(none given)"}`);
  process.exit(1);
}

const replay = await parseDemo(demo, cfg.viewerDir, (s) => console.error(s));
const clips = findClips(replay, cfg);
const tr = replay.meta.tickRate;
const linked = replay.players.find((p) => p.steamid === cfg.linkedSteamId);
console.log(`${replay.meta.map}, ${replay.rounds.length} rounds, focus: ${linked ? linked.name : "everyone (linked account not in this demo)"}`);
for (const c of [...clips].sort((a, b) => a.round - b.round)) {
  const secs = c.parts.reduce((s, p) => s + (p.endTick - p.startTick) / tr, 0);
  const parts = c.parts.length > 1 ? ` [${c.parts.length} parts stitched]` : "";
  console.log(`  ${c.linked ? "*" : " "} R${String(c.round).padStart(2)} ${c.player.padEnd(16).slice(0, 16)} ${c.kinds.join("+").padEnd(16)} ${c.tags.join(", ")}  ${secs.toFixed(0)}s${parts}`);
}
console.log(`${clips.length} clips`);
if (out) {
  const plan = { demo: path.resolve(demo), map: replay.meta.map, tickRate: tr, linkedSteamId: cfg.linkedSteamId, clips };
  fs.writeFileSync(out, JSON.stringify(plan, null, 2));
  console.log(`plan written to ${out}`);
}
