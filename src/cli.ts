// cs2-democlip watch | plan|record <demo> [--all-kills] [--lowlights] [--others] [--player <steamid64>] [--out plan.json] [--max N] [--round N]
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.ts";
import { buildPlan } from "./plan.ts";
import { recordPlan } from "./record.ts";
import { Engine } from "./engine.ts";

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

if (cmd === "watch") {
  // Headless: the same engine as the UI (pnpm start), watching from the start.
  const engine = new Engine();
  engine.setWatching(true, Number(option("--backlog") ?? 0));
  await engine.run();
}

if (cmd !== "plan" && cmd !== "record") {
  console.log("usage: pnpm plan|record <demo.dem> [--all-kills] [--lowlights] [--others] [--player <steamid64>] [--out plan.json] [--max N] [--round N]\n       pnpm watch [--backlog N]    (or pnpm start for the UI)");
  process.exit(cmd ? 1 : 0);
}

const cfg = loadConfig();
if (flag("--all-kills")) cfg.include.allKills = true;
if (flag("--lowlights")) cfg.include.lowlights = true;
if (flag("--others")) cfg.clipOthers = true;
cfg.linkedSteamId = option("--player") ?? cfg.linkedSteamId;
const out = option("--out");
const max = Number(option("--max") ?? 0);
const onlyRound = Number(option("--round") ?? 0);
const demo = args[0];
if (!demo || !fs.existsSync(demo)) {
  console.error(`demo not found: ${demo ?? "(none given)"}`);
  process.exit(1);
}

const built = await buildPlan(demo, cfg, { max, round: onlyRound }, (s) => console.error(s));
const { match, clips } = built;
const tr = match.tickRate;
const linked = match.players.find((p) => p.steamid === cfg.linkedSteamId);
console.log(`${match.map}, ${match.rounds.length} rounds, focus: ${linked ? linked.name : "everyone (linked account not in this demo)"}`);
for (const c of clips) {
  const secs = c.parts.reduce((s, p) => s + (p.endTick - p.startTick) / tr, 0);
  const parts = c.parts.length > 1 ? ` [${c.parts.length} parts stitched]` : "";
  console.log(`  ${c.linked ? "*" : " "} R${String(c.round).padStart(2)} ${c.player.padEnd(16).slice(0, 16)} ${c.kinds.join("+").padEnd(16)} ${c.tags.join(", ")}  ${secs.toFixed(0)}s${parts}`);
}
console.log(`${clips.length} clips`);
const plan = { demo: built.demo, map: built.map, tickRate: tr, linkedSteamId: built.linkedSteamId, clips };
if (cmd === "record") {
  const files = await recordPlan(plan, cfg.record);
  console.log(`${files.length} clips recorded in ${path.join(cfg.record.outDir)}`);
}
if (out) {
  fs.writeFileSync(out, JSON.stringify(plan, null, 2));
  console.log(`plan written to ${out}`);
}
