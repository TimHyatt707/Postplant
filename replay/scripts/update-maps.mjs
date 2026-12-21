#!/usr/bin/env node
// Copies Valve's radar images and overview calibration into packages/map-data from the
// auto-updated cs2-map-icons mirror (github.com/MurkyYT/cs2-map-icons). Re-run after a CS2
// update that changes a map. Usage: node scripts/update-maps.mjs [path-to-existing-clone]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAPS = ["de_ancient", "de_anubis", "de_cache", "de_dust2", "de_inferno", "de_mirage", "de_nuke", "de_overpass", "de_train", "de_vertigo"];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "packages/map-data");
let src = process.argv[2];
if (!src) {
  src = fs.mkdtempSync(path.join(os.tmpdir(), "cs2-map-icons-"));
  execFileSync("git", ["clone", "--depth", "1", "https://github.com/MurkyYT/cs2-map-icons.git", src], { stdio: "inherit" });
}
const rev = execFileSync("git", ["-C", src, "rev-parse", "HEAD"]).toString().trim();

/** Minimal Valve KeyValues parser: returns nested objects of strings. */
function parseKV(text) {
  const tokens = [];
  const re = /"((?:[^"\\]|\\.)*)"|([{}])|\/\/[^\n]*/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1] !== undefined) tokens.push({ s: m[1] });
    else if (m[2]) tokens.push(m[2]);
  }
  let i = 0;
  function block() {
    const obj = {};
    while (i < tokens.length && tokens[i] !== "}") {
      const key = tokens[i++].s;
      if (tokens[i] === "{") {
        i++;
        obj[key] = block();
        i++;
      } else obj[key] = tokens[i++]?.s;
    }
    return obj;
  }
  return block();
}

const radarDir = path.join(src, "images/radars");
fs.mkdirSync(path.join(outDir, "radars"), { recursive: true });
const maps = {};
for (const map of MAPS) {
  const kvFile = path.join(src, "data/radar_info", `${map}.txt`);
  if (!fs.existsSync(kvFile)) {
    console.warn(`skip ${map}: no overview file`);
    continue;
  }
  const kv = Object.values(parseKV(fs.readFileSync(kvFile, "utf8")))[0];
  const entry = {
    posX: Number(kv.pos_x),
    posY: Number(kv.pos_y),
    scale: Number(kv.scale),
  };
  const lower = kv.verticalsections?.lower;
  if (lower) entry.lowerBelowZ = Number(lower.AltitudeMax);
  // Prefer the CS2-style _tga export when a map has both (e.g. Cache); same layout and calibration.
  const pick = (...names) => names.map((n) => path.join(radarDir, n)).find((f) => fs.existsSync(f));
  for (const [level, file] of [
    ["default", pick(`${map}_radar_tga.png`, `${map}_radar_psd.png`)],
    ["lower", pick(`${map}_lower_radar_tga.png`, `${map}_lower_radar_psd.png`)],
  ]) {
    const name = file ? path.basename(file) : `${map}${level === "lower" ? "_lower" : ""}_radar`;
    if (!file) {
      if (level === "default") throw new Error(`missing radar ${name}`);
      if (entry.lowerBelowZ !== undefined) console.warn(`${map}: has vertical sections but no lower radar`);
      continue;
    }
    const dest = path.join(outDir, "radars", `${map}${level === "lower" ? "_lower" : ""}.png`);
    fs.copyFileSync(file, dest);
    // Some exports are 2048 px; calibration assumes 1024, but the viewer stretches the image to 1024 anyway.
    if (level === "lower") entry.hasLower = true;
  }
  if (!entry.hasLower) delete entry.lowerBelowZ;
  maps[map] = entry;
  console.log(map, entry);
}
fs.writeFileSync(
  path.join(outDir, "src/maps.json"),
  JSON.stringify({ source: `MurkyYT/cs2-map-icons@${rev}`, maps }, null, 2) + "\n",
);
