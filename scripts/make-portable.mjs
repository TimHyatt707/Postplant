// Packs the portable app after `tauri build`: CS2 Democlip.exe, its service folder and a
// portable.txt (which makes the app keep settings and HLAE next to it) in one zip.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../desktop");
const conf = JSON.parse(fs.readFileSync(path.join(desktop, "src-tauri/tauri.conf.json"), "utf8"));
const release = path.join(desktop, "src-tauri/target/release");
const name = conf.productName;
const out = path.join(release, "bundle/portable");
const stage = path.join(out, name);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
fs.copyFileSync(path.join(release, `${conf.mainBinaryName}.exe`), path.join(stage, `${name}.exe`));
fs.cpSync(path.join(desktop, "src-tauri/resources/service"), path.join(stage, "service"), { recursive: true, dereference: true });
fs.writeFileSync(
  path.join(stage, "portable.txt"),
  [
    `${name} ${conf.version}, portable.`,
    "",
    "Run CS2 Democlip.exe. Nothing is installed: settings, watch state and the parse cache go in",
    "the data folder here, and HLAE and ffmpeg (installed by the app) in the tools folder here.",
    "Clips go to Videos\\CS2 Democlip unless you pick another folder in Settings.",
    "Needs WebView2, which Windows 10 and 11 already have.",
    "",
    "Delete this file and the app keeps its things in your user folders like the installed app.",
    "",
  ].join("\r\n"),
);
const zip = path.join(out, `${name}_${conf.version}_x64-portable.zip`);
execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-a", "-cf", zip, "-C", out, name], { stdio: "inherit" });
fs.rmSync(stage, { recursive: true, force: true });
console.log(`portable: ${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MiB)`);
