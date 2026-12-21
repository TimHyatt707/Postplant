// Copies CS2 weapon, equipment and kill-feed icons into packages/player/icons.
// Source: github.com/Juknum/counter-strike-icons, which extracts them from the game files.
// The icons are © Valve Corporation, used here the same way as the radar images.
// Usage: node scripts/update-icons.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "packages/player/icons");
const src = fs.mkdtempSync(path.join(os.tmpdir(), "cs2-icons-"));
execFileSync("git", ["clone", "--depth", "1", "https://github.com/Juknum/counter-strike-icons.git", src], { stdio: "inherit" });
const img = path.join(src, "cs2/panorama/images");

const picks = [
  ...fs.readdirSync(path.join(img, "icons/equipment")).filter((f) => f.endsWith(".svg")).map((f) => [`icons/equipment/${f}`, f]),
  ...["icon_headshot", "penetrate", "noscope", "smoke_kill", "blind_kill", "inairkill", "icon_suicide"].map((n) => [`hud/deathnotice/${n}.svg`, `dn_${n}.svg`]),
  ...["armor", "helmet", "defuser", "bomb_c4", "bomb_icon", "health", "dollar_sign", "clock", "stats", "eye"].map((n) => [`icons/ui/${n}.svg`, `ui_${n}.svg`]),
];

fs.mkdirSync(out, { recursive: true });
const ratios = {};
for (const [from, to] of picks) {
  const file = path.join(img, from);
  if (!fs.existsSync(file)) {
    console.warn("missing", from);
    continue;
  }
  // Drop the XML prolog, comments and doctype; they only add bytes.
  const svg = fs
    .readFileSync(file, "utf8")
    .replace(/<\?xml[^>]*>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!DOCTYPE[^>]*>/g, "")
    .replace(/[ \t]+(?=\r?$)/gm, "")
    .trim();
  const vb = /viewBox="\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)/.exec(svg);
  const name = to.replace(/\.svg$/, "");
  ratios[name] = vb ? +(Number(vb[3]) / Number(vb[4])).toFixed(3) : 1;
  fs.writeFileSync(path.join(out, to), svg);
}
fs.writeFileSync(path.join(out, "icons.json"), JSON.stringify(ratios, null, 0) + "\n");
fs.writeFileSync(
  path.join(out, "NOTICE.md"),
  "These icons are © Valve Corporation, extracted from Counter-Strike 2 via github.com/Juknum/counter-strike-icons.\n" +
    "They are used in this fan-made, non-commercial replay viewer the same way as the radar images. Refresh with `node scripts/update-icons.mjs`.\n",
);
console.log(`copied ${Object.keys(ratios).length} icons to ${path.relative(root, out)}`);
