// Records planned clips as in-game video: CS2 through HLAE, driven over its remote console.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { CS2_DIR, DATA, STEAM, type HudOptions, type RecordOptions, type ViewmodelOptions, resolveHlaeDir } from "./config.ts";
import type { Clip } from "./highlights.ts";
import { NetCon, sleep } from "./netcon.ts";
import { customArgsProblem, sizeVideoKbps, videoArgs, type EncodeInfo } from "./encode.ts";
import { demoPlayedAt } from "./parse.ts";
import { hideGame, type GameHider } from "./hide.ts";
import { clipFile, clipSettings } from "./clip-file.ts";
import { windowedVideoConfig } from "./video-config.ts";
import { monitorSize, stretchSize, type Size } from "./stretch.ts";

const DEFAULT_CS2 = path.join(CS2_DIR, "game/bin/win64/cs2.exe");

export interface PlanFile {
  demo: string;
  map: string;
  tickRate: number;
  clips: Clip[];
}

type Log = (s: string) => void;

function hlaeDir(opts: Pick<RecordOptions, "hlaeDir">): string {
  return resolveHlaeDir(opts).dir;
}

/** The game's csgo folder (demos must be played from inside it). */
export function csgoDir(cs2Exe: string): string {
  return path.resolve(path.dirname(cs2Exe), "../../csgo");
}

/** Every CS2 video settings file, so they can be put back after the game changes them. */
function videoConfigs(): string[] {
  const root = path.join(STEAM, "userdata");
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .map((id) => path.join(root, id, "730/local/cfg/cs2_video.txt"))
    .filter((f) => fs.existsSync(f));
}

function backupVideoConfigs(): Map<string, Buffer> {
  return new Map(videoConfigs().map((f) => [f, fs.readFileSync(f)]));
}

/** Video settings changed for a hidden recording and not yet put back (survives a crash or a killed service). */
const PENDING_VIDEO = path.join(DATA, "cs2-video-to-restore.json");

/** Switches every video settings file to a borderless window, after saving the originals to put back. */
function useWindowedVideoConfigs(saved: Map<string, Buffer>, size: { width: number; height: number }): void {
  fs.mkdirSync(path.dirname(PENDING_VIDEO), { recursive: true });
  fs.writeFileSync(PENDING_VIDEO, JSON.stringify(Object.fromEntries([...saved].map(([f, data]) => [f, data.toString("base64")])), null, 2));
  for (const [f, data] of saved) fs.writeFileSync(f, windowedVideoConfig(data.toString("utf8"), size.width, size.height));
}

/** Puts back video settings left switched by a recording that didn't finish. */
export function restorePendingVideoConfigs(log: Log): void {
  if (!fs.existsSync(PENDING_VIDEO)) return;
  try {
    const pending = JSON.parse(fs.readFileSync(PENDING_VIDEO, "utf8")) as Record<string, string>;
    restoreVideoConfigs(new Map(Object.entries(pending).map(([f, b64]) => [f, Buffer.from(b64, "base64")])), log);
  } catch (e) {
    log(`couldn't put CS2's video settings back: ${(e as Error).message}`);
    return;
  }
  fs.rmSync(PENDING_VIDEO, { force: true });
}

function restoreVideoConfigs(saved: Map<string, Buffer>, log: Log): void {
  for (const [f, data] of saved) {
    if (!fs.existsSync(f) || !fs.readFileSync(f).equals(data)) {
      fs.writeFileSync(f, data);
      log(`restored ${f}`);
    }
  }
}

export function cs2Running(): boolean {
  try {
    return execFileSync("tasklist", ["/FI", "IMAGENAME eq cs2.exe", "/NH"], { encoding: "utf8" }).includes("cs2.exe");
  } catch {
    return false;
  }
}

/** The size CS2 records at: the set one, or the game's own. */
export function recordSize(opts: RecordOptions, steamid?: string): { width: number; height: number } {
  return opts.resolution === "fixed" ? { width: opts.width, height: opts.height } : (gameResolution(steamid) ?? { width: 1920, height: 1080 });
}

async function launch(opts: RecordOptions, cs2Exe: string, log: Log, steamid?: string): Promise<void> {
  const dir = hlaeDir(opts);
  const args = ["-steam", "-insecure", "-novid", "-console", `-netconport ${opts.netconPort}`];
  if (opts.hideGame) {
    // Hidden: a borderless window that can sit off-screen (fullscreen can't be moved away). CS2 also
    // reads fullscreen from its video settings, so those are switched to the same window first.
    const size = recordSize(opts, steamid);
    args.push("-windowed", "-noborder", `-w ${size.width}`, `-h ${size.height}`);
  } else if (opts.resolution === "fixed") args.push("-fullscreen", `-w ${opts.width}`, `-h ${opts.height}`);
  if (opts.launchOptions.trim()) args.push(opts.launchOptions.trim());
  log(`launching CS2 through HLAE (${opts.resolution === "fixed" ? `${opts.width}x${opts.height}` : "your game resolution"})`);
  // HLAE expects the entire CS2 command line as a single argument.
  const hlaeArgs = [
    "-customLoader",
    "-noGui",
    "-autoStart",
    "-hookDllPath",
    path.join(dir, "x64", "AfxHookSource2.dll"),
    "-programPath",
    cs2Exe,
    "-cmdLine",
    args.join(" "),
  ];
  const child = spawn(path.join(dir, "HLAE.exe"), hlaeArgs, { detached: true, stdio: "ignore", windowsHide: true });
  await once(child, "spawn");
  child.unref();
}

/** Sends a command and waits until the console has run it (an echo after it comes back). */
export async function run(con: NetCon, cmd: string, timeoutMs = 10_000): Promise<void> {
  const tag = `DEMOCLIP_ACK_${Math.random().toString(36).slice(2, 8)}`;
  const done = con.waitFor(new RegExp(tag), timeoutMs);
  con.send(cmd);
  con.send(`echo ${tag}`);
  await done;
}

/** Reads a cvar's current value ("name = value" in the console). */
async function getCvar(con: NetCon, name: string): Promise<string | null> {
  const line = con.waitFor(new RegExp(`^${name} = `), 5000).catch(() => null);
  con.send(name);
  const l = await line;
  return l ? l.slice(name.length + 3).trim() : null;
}

export async function waitForGame(con: NetCon, log: Log): Promise<void> {
  await con.connect(240_000);
  // The port opens before the console takes commands: retry until an echo comes back.
  for (let i = 0; ; i++) {
    try {
      await run(con, "echo ready", 3000);
      break;
    } catch {
      if (i > 60) throw new Error("CS2 console never answered");
    }
  }
  log("CS2 console connected");
}

/**
 * The console settings behind each HUD switch. Applied through the console only and set back the
 * same way before CS2 quits: CS2 saves (and Steam Cloud syncs) its settings on quit, so files can't
 * simply be restored afterwards.
 */
export function hudCvars(h: HudOptions): [string, string][] {
  const out: [string, string][] = [
    // Movie-making mode: everything but the crosshair and kill feed goes; the rest is forced back below.
    ["cl_draw_only_deathnotices", h.hud ? "false" : "true"],
    ["cl_drawhud_force_radar", h.radar ? (h.hud ? "0" : "1") : "-1"],
    ["cl_drawhud_force_deathnotices", h.killfeed ? "0" : "-1"],
    ["cl_drawhud_force_teamid_overhead", h.teamNames ? (h.hud ? "0" : "1") : "-1"],
    ["crosshair", h.crosshair ? "true" : "false"],
    ["r_drawviewmodel", h.weapon ? "true" : "false"],
    ["hud_showtargetid", h.targetNames ? "true" : "false"],
    ["spec_show_xray", h.xray ? "1" : "0"],
  ];
  // Off with the normal crosshair too. On leaves the player's own choice per grenade alone.
  if (!h.crosshair || !h.grenadeCrosshair) for (const g of ["fire", "smoke", "flash", "explosive", "decoy"]) out.push([`cl_grenadecrosshair_${g}`, "false"]);
  if (!h.stats) {
    for (const c of [
      "cl_hud_telemetry_frametime_show",
      "cl_hud_telemetry_ping_show",
      "cl_hud_telemetry_net_misdelivery_show",
      "cl_hud_telemetry_net_quality_graph_show",
      "cl_hud_telemetry_serverrecvmargin_graph_show",
      "cl_showfps",
      "cl_trueview_show_status",
      "r_show_build_info",
    ])
      out.push([c, "0"]);
  }
  return out;
}

/**
 * HLAE's viewmodel override. Demos carry every player's own viewmodel, so CS2's viewmodel_ settings
 * do nothing here; HLAE's is its own state, and the player's settings stay untouched.
 */
export function viewmodelCommands(v: ViewmodelOptions): string[] {
  if (!v.custom) return ["mirv_viewmodel enabled 0"];
  const hand = v.hand === "right" ? "0" : v.hand === "left" ? "1" : "*";
  return [`mirv_viewmodel set ${v.x} ${v.y} ${v.z} ${v.fov} ${hand}`, "mirv_viewmodel enabled 1"];
}

/** Settings changed for a recording and not yet set back (survives a crash or a killed service). */
const PENDING_RESTORE = path.join(DATA, "cs2-settings-to-restore.json");

function readPendingRestore(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(PENDING_RESTORE, "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

function writePendingRestore(values: Map<string, string>): void {
  fs.mkdirSync(path.dirname(PENDING_RESTORE), { recursive: true });
  fs.writeFileSync(PENDING_RESTORE, JSON.stringify(Object.fromEntries(values), null, 2));
}

/** Same value, as CS2 prints it (true/false/1/0, 0.500000/0.5). */
function sameValue(a: string, b: string): boolean {
  const n = (v: string) => (v === "true" ? "1" : v === "false" ? "0" : /^-?[\d.]+$/.test(v) ? String(Number(v)) : v);
  return n(a) === n(b);
}

export function quote(s: string): string {
  return `"${s.replace(/"/g, "'").replace(/[\x00-\x1f\x7f]/g, " ")}"`;
}

export function ffmpegPath(opts: Pick<RecordOptions, "hlaeDir">): string {
  // HLAE also takes an ffmpeg.ini pointing at an ffmpeg elsewhere.
  const ini = path.join(hlaeDir(opts), "ffmpeg", "ffmpeg.ini");
  if (fs.existsSync(ini)) {
    const p = /^\s*Path\s*=\s*(.+?)\s*$/im.exec(fs.readFileSync(ini, "utf8"))?.[1];
    if (p && fs.existsSync(p)) return p;
  }
  return path.join(hlaeDir(opts), "ffmpeg", "bin", "ffmpeg.exe");
}

/** Newest take folder HLAE made under the record path. */
function newestTake(recordPath: string, after: Set<string>): string | null {
  if (!fs.existsSync(recordPath)) return null;
  const takes = fs.readdirSync(recordPath).filter((d) => d.startsWith("take") && !after.has(d));
  takes.sort();
  return takes.length ? path.join(recordPath, takes.at(-1)!) : null;
}

function findFile(dir: string, re: RegExp): string | null {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const f = findFile(p, re);
      if (f) return f;
    } else if (re.test(e.name)) return p;
  }
  return null;
}

function ffmpeg(opts: RecordOptions, args: string[]): void {
  execFileSync(ffmpegPath(opts), ["-y", "-hide_banner", "-loglevel", "error", ...args], { stdio: "inherit" });
}

/** True once the take's video file is complete (ffmpeg can read a frame from it). */
function takeReadable(opts: RecordOptions, take: string): boolean {
  const video = findFile(take, /\.mp4$/);
  if (!video) return false;
  try {
    execFileSync(ffmpegPath(opts), ["-v", "error", "-i", video, "-map", "0:v:0", "-frames:v", "1", "-f", "null", "-"], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/** HLAE's ffmpeg finishes the file after recording ends; slow encoder settings take a while. */
async function waitForTake(opts: RecordOptions, take: string, log: Log): Promise<void> {
  const until = Date.now() + 10 * 60_000;
  let said = false;
  while (!takeReadable(opts, take)) {
    if (Date.now() > until) throw new Error("the recorded video never finished encoding");
    if (!said && (said = true)) log("  waiting for the encoder to finish the video");
    await sleep(1000);
  }
}

/** Video + WAV of one take -> an MP4 part. */
function muxTake(opts: RecordOptions, take: string, out: string): void {
  const video = findFile(take, /\.mp4$/);
  if (!video) throw new Error(`no video in ${take}`);
  const wav = findFile(take, /\.wav$/);
  if (wav) ffmpeg(opts, ["-i", video, "-i", wav, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", `${opts.audioKbps || 192}k`, "-shortest", out]);
  else fs.copyFileSync(video, out);
}

/** Joins parts end to end (same encoding, so no re-encode). */
function stitch(opts: RecordOptions, parts: string[], out: string): void {
  if (parts.length === 1) {
    fs.copyFileSync(parts[0]!, out);
    return;
  }
  const list = out + ".txt";
  fs.writeFileSync(list, parts.map((p) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n"));
  ffmpeg(opts, ["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", out]);
  fs.rmSync(list);
}

/**
 * For the file size limit: re-encodes a clip that came out over `limit` bytes (encoders can
 * overshoot), lowering the bitrate until it fits. The audio is kept as it is.
 */
function fitToSize(opts: RecordOptions, file: string, limit: number, seconds: number, videoKbps: number, log: Log): number {
  let kbps = videoKbps;
  for (let i = 0; i < 3; i++) {
    const size = fs.statSync(file).size;
    if (size <= limit) return kbps;
    kbps = Math.max(200, Math.floor(kbps * (limit / size) * 0.95));
    log(`  ${(size / 1e6).toFixed(1)} MB is over the ${(limit / 1e6).toFixed(0)} MB limit; re-encoding at ${kbps} kbps`);
    const tmp = file.replace(/\.mp4$/i, ".fit.mp4");
    const args = videoArgs({ ...opts, customArgs: "", rateMode: "size", videoKbps: kbps }).split(/\s+/);
    ffmpeg(opts, ["-i", file, ...args, "-c:a", "copy", "-t", String(Math.ceil(seconds + 1)), tmp]);
    fs.renameSync(tmp, file);
  }
  if (fs.statSync(file).size > limit) log(`  still over the limit after re-encoding (${(fs.statSync(file).size / 1e6).toFixed(1)} MB)`);
  return kbps;
}

/** "2026-12-13 0609": when the match was played, for flat clip names. */
function matchStamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
}

/** "de_inferno" -> "Inferno". */
function mapLabel(map: string): string {
  const m = map.replace(/^[a-z]+_/, "");
  return m ? m[0]!.toUpperCase() + m.slice(1) : "";
}

function safeName(s: string): string {
  return s.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** One recorded clip, as kept in clips.json (in the match subfolder, or in the clips folder itself) for the library. */
export interface ClipRecord {
  file: string;
  id: string;
  title: string;
  tags: string[];
  kinds: string[];
  round: number;
  player: string;
  steamid: string;
  linked: boolean;
  map: string;
  demo: string;
  /** When the demo file was made (roughly when the match was played). */
  demoTime: number;
  seconds: number;
  recordedAt: number;
  /** File size and what it was encoded with (clips recorded from 0.8.0 on), for size estimates. */
  bytes?: number;
  enc?: EncodeInfo;
  /** Fingerprint of the settings it was recorded with (see clip-file.ts). */
  settings?: string;
}

/** The resolution CS2 runs at for this account (its cs2_video.txt), else the first one found. */
export function gameResolution(steamid?: string): { width: number; height: number } | null {
  const files = videoConfigs();
  if (steamid && /^\d{17}$/.test(steamid)) {
    const account = String(BigInt(steamid) - 76561197960265728n);
    files.sort((a, b) => Number(b.includes(`${path.sep}${account}${path.sep}`)) - Number(a.includes(`${path.sep}${account}${path.sep}`)));
  }
  for (const f of files) {
    const t = fs.readFileSync(f, "utf8");
    const w = Number(/"setting\.defaultres"\s+"(\d+)"/.exec(t)?.[1]);
    const h = Number(/"setting\.defaultresheight"\s+"(\d+)"/.exec(t)?.[1]);
    if (w && h) return { width: w, height: h };
  }
  return null;
}

/** The encode settings a recording uses now, with the clip's final size (after stretching). */
export function encodeInfo(opts: RecordOptions, monitor: Size | null, steamid?: string): EncodeInfo {
  const src = recordSize(opts, steamid);
  const res = stretchSize(src, opts.stretch, monitor) ?? src;
  return {
    codec: opts.codec,
    encoder: opts.encoder,
    rateMode: opts.rateMode,
    crf: opts.crf,
    videoKbps: opts.videoKbps,
    audioKbps: opts.audioKbps || 192,
    customArgs: opts.customArgs,
    width: res.width,
    height: res.height,
    fps: opts.fps,
  };
}

export interface RecordHooks {
  /** Before each clip: index (0-based), count, clip. */
  onClip?: (i: number, n: number, clip: Clip) => void;
  /** Checked between clips: true stops the run (CS2 is closed as usual). */
  shouldStop?: () => boolean;
}

export function readLibraryIndex(dir: string): ClipRecord[] {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "clips.json"), "utf8")) as ClipRecord[];
  } catch {
    return [];
  }
}

function addToLibraryIndex(dir: string, rec: ClipRecord): void {
  const list = readLibraryIndex(dir).filter((r) => r.file !== rec.file);
  list.push(rec);
  list.sort((a, b) => a.round - b.round);
  fs.writeFileSync(path.join(dir, "clips.json"), JSON.stringify(list, null, 2));
}

export async function recordPlan(plan: PlanFile, opts: RecordOptions, log: Log = console.log, hooks: RecordHooks = {}): Promise<string[]> {
  const cs2Exe = opts.cs2Exe || DEFAULT_CS2;
  if (!fs.existsSync(path.join(hlaeDir(opts), "HLAE.exe"))) throw new Error(`HLAE isn't installed (looked in ${hlaeDir(opts)}). Install it in Settings → HLAE.`);
  if (!fs.existsSync(ffmpegPath(opts)) && !fs.existsSync(path.join(hlaeDir(opts), "ffmpeg", "ffmpeg.ini"))) throw new Error("ffmpeg isn't installed for HLAE. Install it in Settings → HLAE.");
  if (!fs.existsSync(ffmpegPath(opts))) throw new Error(`HLAE has no ffmpeg at ${ffmpegPath(opts)}`);
  if (!plan.clips.length) return [];
  const argsProblem = opts.customArgs.trim() ? customArgsProblem(opts.customArgs) : null;
  if (argsProblem) throw new Error(`Custom ffmpeg options: ${argsProblem}`);
  if (opts.launchOptions.includes('"')) throw new Error("Extra launch options can't contain double quotes.");

  // Read before CS2 starts, since it may switch the monitor's resolution.
  const monitor = opts.stretch === "monitor" ? await monitorSize() : null;
  if (opts.stretch === "monitor" && !monitor) log("couldn't read the monitor's size; stretching to 16:9");
  const linked = (plan as { linkedSteamId?: string }).linkedSteamId;
  const source = recordSize(opts, linked);
  const stretch = stretchSize(source, opts.stretch, monitor);
  if (stretch) log(`stretching ${source.width}x${source.height} to ${stretch.width}x${stretch.height}`);

  const con = new NetCon(opts.netconPort);
  if (!cs2Running()) restorePendingVideoConfigs(log);
  const saved = backupVideoConfigs();
  // Reuse a CS2 that is already listening on our console port (handy while developing); otherwise start one.
  let launched = false;
  let hider: GameHider | null = null;
  try {
    await con.connect(1500);
    log("using the CS2 that is already running");
    await run(con, "echo ready", 5000);
  } catch {
    if (cs2Running()) throw new Error("CS2 is running without HLAE's console port: close it first");
    if (opts.hideGame) {
      useWindowedVideoConfigs(saved, recordSize(opts, (plan as { linkedSteamId?: string }).linkedSteamId));
      hider = await hideGame(log);
      log("hiding CS2 while it records (off-screen, muted in Windows)");
    }
    await launch(opts, cs2Exe, log, (plan as { linkedSteamId?: string }).linkedSteamId);
    launched = true;
    try {
      await waitForGame(con, log);
    } catch (e) {
      await hider?.stop();
      if (!cs2Running()) {
        restoreVideoConfigs(saved, log);
        fs.rmSync(PENDING_VIDEO, { force: true });
      }
      throw e;
    }
  }

  // The demo has to be inside the game's csgo folder; copy it in if it isn't.
  const csgo = csgoDir(cs2Exe);
  let demoRel = path.relative(csgo, plan.demo);
  let tempDemo: string | null = null;
  if (demoRel.startsWith("..") || path.isAbsolute(demoRel)) {
    tempDemo = path.join(csgo, "replays", "democlip", path.basename(plan.demo));
    fs.mkdirSync(path.dirname(tempDemo), { recursive: true });
    fs.copyFileSync(plan.demo, tempDemo);
    demoRel = path.relative(csgo, tempDemo);
  }

  const demoBase = path.basename(plan.demo).replace(/\.dem(\.bz2)?$/, "");
  const perMatch = opts.subfolderPerMatch !== false;
  const outDir = perMatch ? path.join(opts.outDir, demoBase) : opts.outDir;
  const rawDir = perMatch ? path.join(outDir, "raw") : path.join(outDir, ".democlip-raw", demoBase);
  // Without match folders, names carry the match so clips from different games don't collide.
  const demoTime = fs.existsSync(plan.demo) ? demoPlayedAt(plan.demo, fs.statSync(plan.demo).mtimeMs) : Date.now();
  const prefix = perMatch ? "" : `${matchStamp(demoTime)} ${mapLabel(plan.map)} `;
  fs.mkdirSync(rawDir, { recursive: true });
  const written: string[] = [];
  // The player's own settings we change while recording, put back at the end. Values left over from
  // an interrupted run are the player's real ones, so they win over what the console says now.
  const restoreCvars = new Map<string, string>(Object.entries(readPendingRestore()));
  if (restoreCvars.size) log(`setting back ${restoreCvars.size} CS2 settings left changed by an interrupted recording`);
  /** Changes a setting for the recording, remembering the player's value first. */
  const change = async (name: string, value: string): Promise<void> => {
    if (!restoreCvars.has(name)) {
      const now = await getCvar(con, name);
      if (now === null) {
        log(`couldn't read ${name}; leaving it as it is`);
        return;
      }
      if (sameValue(now, value)) return;
      restoreCvars.set(name, now);
      writePendingRestore(restoreCvars);
    }
    await run(con, `${name} ${value}`);
  };
  try {
    // Both are read when a demo loads. TrueView: 0 = off, 1 = when the demo's game version matches.
    await change("cl_demo_predict", opts.trueView ? "1" : "0");
    await change("demo_ui_mode", opts.hud.playbackBar ? "2" : "0");
    log(`loading ${demoRel}`);
    const loaded = con.waitFor(/Demo Skipping finished|received full update/i, 180_000);
    con.send(`playdemo ${quote(demoRel.replace(/\.dem$/, ""))}`);
    await loaded;
    await sleep(3000);

    for (const [name, value] of hudCvars(opts.hud)) await change(name, value);
    for (const c of viewmodelCommands(opts.viewmodel)) await run(con, c);
    // HLAE's kill feed controls (its own state, not saved by CS2): a long lifetime keeps kills up.
    if (opts.hud.killfeed && opts.hud.killfeedStays) await run(con, "mirv_deathmsg lifetime 600");
    const setup = [
      "demo_pause",
      "engine_no_focus_sleep 0",
      `mirv_streams record name ${quote(rawDir)}`,
      "mirv_streams record screen enabled 1",
      `mirv_streams settings add ffmpeg democlip "${videoArgs(opts, stretch)} {QUOTE}{AFX_OUTPUT_FILE}{QUOTE}"`,
      "mirv_streams record screen settings democlip",
      "mirv_streams record startMovieWav 1",
      `mirv_streams record fps ${opts.fps}`,
    ].filter(Boolean);
    for (const c of setup) await run(con, c);

    const preroll = 2 * plan.tickRate;
    for (const [ci, clip] of plan.clips.entries()) {
      if (hooks.shouldStop?.()) {
        log("stopped");
        break;
      }
      hooks.onClip?.(ci, plan.clips.length, clip);
      log(`[${ci + 1}/${plan.clips.length}] ${clip.title}`);
      const parts: string[] = [];
      const seenBefore = new Set(fs.readdirSync(rawDir));
      const clipSeconds = clip.parts.reduce((s, p) => s + (p.endTick - p.startTick) / plan.tickRate, 0);
      // File size limit: this clip's own bitrate, from its length and the audio bitrate.
      const sized = opts.rateMode === "size" && !opts.customArgs.trim();
      let clipKbps = sized ? sizeVideoKbps(opts.maxClipMB, clipSeconds, opts.audioKbps || 192) : opts.videoKbps;
      if (sized) {
        await run(con, `mirv_streams settings add ffmpeg democlip${ci} "${videoArgs({ ...opts, videoKbps: clipKbps }, stretch)} {QUOTE}{AFX_OUTPUT_FILE}{QUOTE}"`);
        await run(con, `mirv_streams record screen settings democlip${ci}`);
      }
      // Music kit audio: the player's own music volume, muted, or turned up when it's muted but wanted.
      const music = opts.musicKit !== false || (opts.musicRoundWin && !!clip.roundWin);
      if (music) {
        const own = restoreCvars.get("snd_musicvolume") ?? (await getCvar(con, "snd_musicvolume"));
        if (own !== null) await change("snd_musicvolume", Number(own) > 0 ? own : "0.5");
      } else await change("snd_musicvolume", "0");
      if (opts.hud.killfeed) {
        // The clipped player's kills get CS2's "your kill" outline; others can be left out.
        await run(con, "mirv_deathmsg filter clear");
        if (/^\d{17}$/.test(clip.steamid)) {
          await run(con, `mirv_deathmsg localPlayer x${clip.steamid}`);
          if (opts.hud.killfeedOnlyPlayer) await run(con, `mirv_deathmsg filter add attackerMatch=!x${clip.steamid} block=1`);
        }
      }
      for (const [pi, part] of clip.parts.entries()) {
        const seen = new Set(fs.existsSync(rawDir) ? fs.readdirSync(rawDir) : []);
        const endTag = `DEMOCLIP_END_${ci}_${pi}`;
        // By slot: spec_player by name fails for names with spaces or dots.
        const spec = clip.spec > 0 ? `spec_player ${clip.spec}` : `spec_player ${quote(clip.player)}`;
        for (const c of [
          "mirv_cmd clear",
          `mirv_cmd addAtTick ${part.startTick - 32} ${spec}`,
          `mirv_cmd addAtTick ${part.startTick} mirv_streams record start`,
          `mirv_cmd addAtTick ${part.endTick} mirv_streams record end`,
          `mirv_cmd addAtTick ${part.endTick} echo ${endTag}`,
        ])
          await run(con, c);
        const ended = con.waitFor(new RegExp(endTag), 300_000 + ((part.endTick - part.startTick) / plan.tickRate) * 4000);
        con.send(`demo_gototick ${Math.max(0, part.startTick - preroll)}`);
        con.send("demo_resume");
        await sleep(1500);
        con.send(spec);
        await ended;
        con.send("demo_pause");
        await sleep(1500);
        const take = newestTake(rawDir, seen);
        if (!take) throw new Error("recording made no take folder");
        await waitForTake(opts, take, log);
        const partFile = path.join(rawDir, `${clip.id}-part${pi}.mp4`);
        muxTake(opts, take, partFile);
        parts.push(partFile);
      }
      const settings = clipSettings(opts, source, stretch, clip.parts, music);
      const out = clipFile(outDir, safeName(`${prefix}${clip.title}`), { id: clip.id, settings }, readLibraryIndex(outDir), opts.replaceClips, written);
      stitch(opts, parts, out);
      if (sized) clipKbps = fitToSize(opts, out, opts.maxClipMB * 1e6, clipSeconds, clipKbps, log);
      written.push(out);
      // The raw takes and parts are only needed until the clip is joined.
      for (const d of fs.readdirSync(rawDir)) if (!seenBefore.has(d)) fs.rmSync(path.join(rawDir, d), { recursive: true, force: true });
      addToLibraryIndex(outDir, {
        file: path.basename(out),
        id: clip.id,
        title: clip.title,
        tags: clip.tags,
        kinds: clip.kinds,
        round: clip.round,
        player: clip.player,
        steamid: clip.steamid,
        linked: clip.linked,
        map: plan.map,
        demo: plan.demo,
        demoTime,
        seconds: clipSeconds,
        recordedAt: Date.now(),
        bytes: fs.statSync(out).size,
        enc: encodeInfo({ ...opts, videoKbps: clipKbps }, monitor, linked),
        settings,
      });
      log(`  -> ${out}`);
    }
  } finally {
    con.send("mirv_cmd clear");
    for (const c of ["mirv_deathmsg filter clear", "mirv_deathmsg lifetime default", "mirv_deathmsg localPlayer default", "mirv_viewmodel enabled 0"]) con.send(c);
    if (restoreCvars.size) {
      try {
        for (const [name, value] of restoreCvars) await run(con, `${name} ${value}`);
        fs.rmSync(PENDING_RESTORE, { force: true });
      } catch {
        log("couldn't set CS2's settings back; they will be on the next recording");
      }
    }
    // Unmute before CS2 quits (Windows remembers an app's mute), but keep it off-screen and out of
    // focus until it has closed.
    if (hider && launched) await hider.quitting();
    else if (hider) await hider.stop();
    if (launched) {
      con.send("quit");
      for (let i = 0; i < 60 && cs2Running(); i++) await sleep(1000);
      await hider?.stop();
      restoreVideoConfigs(saved, log);
      if (!cs2Running()) fs.rmSync(PENDING_VIDEO, { force: true });
    }
    con.close();
    if (tempDemo) fs.rmSync(tempDemo, { force: true });
    if (fs.existsSync(rawDir) && !fs.readdirSync(rawDir).length) fs.rmdirSync(rawDir);
    const rawRoot = path.join(opts.outDir, ".democlip-raw");
    if (!perMatch && fs.existsSync(rawRoot) && !fs.readdirSync(rawRoot).length) fs.rmdirSync(rawRoot);
  }
  return written;
}
