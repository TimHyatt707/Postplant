import { isSealed, reveal, seal } from "./secrets.ts";
import { STRETCH_MODES, type Stretch } from "./stretch.ts";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Where the app's code and ui/ live. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/**
 * Where settings, watch state and the parse cache go: the project folder when run from source,
 * the app's data folder (set by the desktop app) when installed.
 */
export const DATA = process.env.DEMOCLIP_DATA ? path.resolve(process.env.DEMOCLIP_DATA) : ROOT;
/** The desktop app sets DEMOCLIP_DATA; it keeps clips in Videos rather than its data folder. */
export const INSTALLED = !!process.env.DEMOCLIP_DATA;
/**
 * Where Democlip installs HLAE (and ffmpeg) itself: tools/ when run from source, the app's local
 * data folder when installed, or next to the portable app.
 */
export const TOOLS = process.env.DEMOCLIP_TOOLS ? path.resolve(process.env.DEMOCLIP_TOOLS) : path.join(ROOT, "tools");
const DEFAULT_STEAM = "C:/Program Files (x86)/Steam";

function regValue(key: string, name: string): string | null {
  try {
    const out = execFileSync("reg", ["query", key, "/v", name], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    return new RegExp(`${name}\\s+REG_\\w+\\s+(.+)`, "i").exec(out)?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

/** The path as Windows spells it (the registry keeps Steam's in lower case). */
function realCase(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** Steam's folder, from the registry (wherever it was installed), else the usual place. */
function findSteam(): string {
  for (const [key, name] of [
    ["HKCU\\Software\\Valve\\Steam", "SteamPath"],
    ["HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam", "InstallPath"],
    ["HKLM\\SOFTWARE\\Valve\\Steam", "InstallPath"],
  ] as const) {
    const p = regValue(key, name);
    if (p && fs.existsSync(path.join(p, "steamapps"))) return realCase(p);
  }
  return path.resolve(DEFAULT_STEAM);
}

/** Every Steam library folder, from steamapps/libraryfolders.vdf (Steam's own folder first). */
export function steamLibraries(steam: string): string[] {
  const libs = [realCase(steam)];
  try {
    const vdf = fs.readFileSync(path.join(steam, "steamapps", "libraryfolders.vdf"), "utf8");
    for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) {
      const p = realCase(m[1]!.replace(/\\\\/g, "\\"));
      if (!libs.some((l) => l.toLowerCase() === p.toLowerCase())) libs.push(p);
    }
  } catch {
    // no library list: only Steam's own folder
  }
  return libs;
}

/** CS2's install folder: the library holding app 730, with the folder name from its manifest. */
export function findCs2(steam: string): string {
  for (const lib of steamLibraries(steam)) {
    const apps = path.join(lib, "steamapps");
    let dir = "Counter-Strike Global Offensive";
    try {
      dir = /"installdir"\s+"([^"]+)"/.exec(fs.readFileSync(path.join(apps, "appmanifest_730.acf"), "utf8"))?.[1] ?? dir;
    } catch {
      if (!fs.existsSync(path.join(apps, "common", dir, "game"))) continue;
    }
    const p = path.join(apps, "common", dir);
    if (fs.existsSync(path.join(p, "game"))) return p;
  }
  return path.join(steam, "steamapps", "common", "Counter-Strike Global Offensive");
}

export const STEAM = findSteam();
export const CS2_DIR = findCs2(STEAM);

export interface IncludeOptions {
  /** Rounds where the player got at least `minMultiKill` kills, however far apart. */
  multiKills: boolean;
  minMultiKill: number;
  /** Bursts of at least `minQuickKill` kills, each within `quickKillSec` seconds of the one before. */
  quickKills: boolean;
  minQuickKill: number;
  quickKillSec: number;
  /** Rounds the player won as the last one alive against at least `minClutch` enemies. */
  clutches: boolean;
  minClutch: number;
  /** Wallbangs, noscopes, through-smoke, blind, knife and zeus kills. */
  specialKills: boolean;
  /** Every kill, each its own clip. Off by default. */
  allKills: boolean;
  /** Team kills, suicides and falls, bomb deaths, dying blind, getting knifed or tased. Off by default. */
  lowlights: boolean;
}

export interface Config {
  /** The account clips focus on. Empty: the account last logged in to Steam on this PC. */
  linkedSteamId: string;
  /** Also clip other players' highlights (each tagged with whose they are). */
  clipOthers: boolean;
  /** Desktop app: the window's close button hides it to the tray (true) or quits Democlip (false). Read by the app itself. */
  closeToTray: boolean;
  /** Clips start playing when opened in the Clips list. */
  autoplayClips: boolean;
  include: IncludeOptions;
  padBeforeSec: number;
  padAfterSec: number;
  /** Kills in one highlight further apart than this become separate parts, stitched together. */
  stitchGapSec: number;
  record: RecordOptions;
  watch: WatchOptions;
  bot: BotOptions;
}

/** Optional link to the match bot (github.com/noman1000/cs2-match-bot). */
export interface BotOptions {
  enabled: boolean;
  /** hosted: Postplant runs the bot itself. remote: connect to a bot running elsewhere (Docker, a server). */
  mode: "hosted" | "remote";
  /** hosted: the Steam Web API key the bot finds new matches with. */
  apiKey: string;
  /** hosted: minutes between the bot's checks for new matches. */
  pollMinutes: number;
  /** remote: the bot's API, e.g. http://192.168.1.20:8730. */
  url: string;
  /** remote: the bot's BOT_TOKEN. */
  token: string;
  /** Delete a demo fetched from the bot once its clips are recorded (the bot keeps its own copy). */
  deleteDemos: boolean;
  /** Delete demos from the bot `deleteAfterDays` days after they were downloaded, clipped or not. */
  deleteOld: boolean;
  deleteAfterDays: number;
}

export interface WatchOptions {
  /**
   * Folders to watch for new demos; each folder's `replays` subfolder is watched too, as in the
   * 2D viewer. Empty: CS2's own folder (its replays are where in-game downloads go).
   */
  folders: string[];
  pollMinutes: number;
  /** At most this many clips per match (best first); 0 = all. */
  maxClipsPerMatch: number;
}

export interface RecordOptions {
  /** Empty: an HLAE in %USERPROFILE%/Tools/HLAE if there is one, else the one Democlip installs. */
  hlaeDir: string;
  /** Install HLAE and ffmpeg when missing, and update HLAE when a new version is out. */
  hlaeAutoUpdate: boolean;
  /** Empty: found under the default Steam library. */
  cs2Exe: string;
  netconPort: number;
  outDir: string;
  /** true: clips/<match>/R3 player 3k.mp4. false: every clip straight in outDir, named with the match date and map. */
  subfolderPerMatch: boolean;
  /** A clip recorded again with other settings replaces the old one (false: it's saved next to it). */
  replaceClips: boolean;
  /**
   * "game": record at the player's own in-game resolution and aspect ratio (4:3, low res...).
   * "fixed": switch CS2 to width x height for the recording (their settings are put back afterwards).
   */
  resolution: "game" | "fixed";
  width: number;
  height: number;
  /** Stretch the clip to the main monitor's size or to a shape, whatever the resolution ("off": as recorded). */
  stretch: Stretch;
  fps: number;
  /** Quality, lower = better and bigger: x264/x265's CRF, or a GPU encoder's constant quality. */
  crf: number;
  /** H.264 (AVC) plays everywhere; H.265 (HEVC) is about as good at a smaller size; AV1 (experimental) is smaller still. */
  codec: "h264" | "hevc" | "av1";
  /** AAC audio bitrate in kbps. */
  audioKbps: number;
  /** Music kit audio (round start and end music, MVP anthems) in clips; off mutes it. */
  musicKit: boolean;
  /** Clips with the kill that wins the round keep the music (even with musicKit off) and run on through the MVP anthem. */
  musicRoundWin: boolean;
  /**
   * CS2's TrueView: replays the player's own inputs to show what they saw. It can play weapon
   * switches twice, so it's off unless asked for.
   */
  trueView: boolean;
  /** "crf": constant quality (size varies with the action); "bitrate": a target average bitrate; "size": each clip under maxClipMB. */
  rateMode: "crf" | "bitrate" | "size";
  /** For rateMode "size": the most a clip may weigh, in MB (10^6 bytes). */
  maxClipMB: number;
  /** Run CS2 windowed off-screen and muted in Windows while recording (the clips keep their sound). */
  hideGame: boolean;
  /** Target video bitrate in kbps, for rateMode "bitrate". */
  videoKbps: number;
  /** "cpu" (x264/x265) or a GPU's encoder: "amf" (AMD), "nvenc" (NVIDIA), "qsv" (Intel). */
  encoder: "cpu" | "amf" | "nvenc" | "qsv";
  /** Advanced: ffmpeg video options used instead of codec/encoder/quality (the output file is added). */
  customArgs: string;
  /** Advanced: extra CS2 launch options when the clipper starts CS2. */
  launchOptions: string;
  /** What of CS2's HUD shows in clips. */
  hud: HudOptions;
  /** Where the gun and hands sit on screen in clips. */
  viewmodel: ViewmodelOptions;
}

export interface ViewmodelOptions {
  /** false: each player's own viewmodel, as the demo has it; true: the values below. */
  custom: boolean;
  fov: number;
  /** Right (+) or left (-). */
  x: number;
  /** Forward (+) or back (-). */
  y: number;
  /** Up (+) or down (-). */
  z: number;
  /** Which hand holds the gun; "own": the player's choice. */
  hand: "own" | "right" | "left";
}

/** What CS2 accepts for each viewmodel setting. */
export const VIEWMODEL_RANGE = { fov: [54, 68], x: [-2, 2.5], y: [-2, 2], z: [-2, 2] } as const;

/** Each part of CS2's screen that can be shown or hidden in clips (true = shown). */
export interface HudOptions {
  /** The demo playback bar along the bottom. */
  playbackBar: boolean;
  /** Scoreboard bar along the top, health / armor / money, weapon list. */
  hud: boolean;
  radar: boolean;
  killfeed: boolean;
  /** Kills stay in the kill feed until the clip (or stitched part) ends instead of fading after a few seconds. */
  killfeedStays: boolean;
  /** Only the clipped player's kills in the kill feed. */
  killfeedOnlyPlayer: boolean;
  crosshair: boolean;
  /** The lineup crosshair that replaces the normal one while a grenade's pin is pulled. */
  grenadeCrosshair: boolean;
  /** The gun and hands. */
  weapon: boolean;
  /** Names and equipment over teammates' heads. */
  teamNames: boolean;
  /** The name of the player under the crosshair. */
  targetNames: boolean;
  /** Outlines of players through walls. */
  xray: boolean;
  /** FPS / ping readouts, the TrueView notice and the build info in the corner. */
  stats: boolean;
}

const DEFAULTS: Config = {
  linkedSteamId: "",
  clipOthers: false,
  closeToTray: true,
  autoplayClips: true,
  include: {
    multiKills: true,
    minMultiKill: 3,
    quickKills: false,
    minQuickKill: 3,
    quickKillSec: 6,
    clutches: true,
    minClutch: 2,
    specialKills: true,
    allKills: false,
    lowlights: false,
  },
  padBeforeSec: 4,
  padAfterSec: 2,
  stitchGapSec: 8,
  record: {
    hlaeDir: "",
    hlaeAutoUpdate: true,
    cs2Exe: "",
    netconPort: 2121,
    outDir: "clips",
    subfolderPerMatch: true,
    replaceClips: false,
    resolution: "game",
    width: 1920,
    height: 1080,
    stretch: "off",
    fps: 60,
    crf: 20,
    codec: "h264",
    audioKbps: 192,
    musicKit: true,
    musicRoundWin: false,
    trueView: false,
    rateMode: "crf",
    maxClipMB: 25,
    hideGame: false,
    videoKbps: 30_000,
    encoder: "cpu",
    customArgs: "",
    launchOptions: "",
    hud: {
      playbackBar: false,
      hud: true,
      radar: true,
      killfeed: true,
      killfeedStays: true,
      killfeedOnlyPlayer: false,
      crosshair: true,
      grenadeCrosshair: true,
      weapon: true,
      teamNames: true,
      targetNames: true,
      xray: false,
      stats: false,
    },
    viewmodel: { custom: false, fov: 60, x: 1, y: 1, z: -1, hand: "own" },
  },
  watch: {
    folders: [],
    pollMinutes: 2,
    maxClipsPerMatch: 0,
  },
  bot: {
    enabled: false,
    mode: "hosted",
    apiKey: "",
    pollMinutes: 10,
    url: "",
    token: "",
    deleteDemos: false,
    deleteOld: false,
    deleteAfterDays: 30,
  },
};

export const CONFIG_FILE = path.join(DATA, "config.json");

/** Where "clips" (the default clips folder) points. */
export function defaultClipsDir(): string {
  if (!INSTALLED) return path.join(ROOT, "clips");
  // Before 0.5.0 the app was CS2 Autoclip: keep using its clips folder if that's where clips are.
  const dir = path.join(os.homedir(), "Videos", "Postplant");
  const old = path.join(os.homedir(), "Videos", "CS2 Autoclip");
  return !fs.existsSync(dir) && fs.existsSync(old) ? old : dir;
}

/** The settings as written in config.json, with defaults filled in (paths not resolved). */
export function readSettings(file = CONFIG_FILE): Config {
  const raw = readRaw(file);
  return {
    ...DEFAULTS,
    ...raw,
    include: { ...DEFAULTS.include, ...raw.include },
    record: readRecord(raw.record),
    watch: { ...DEFAULTS.watch, ...raw.watch },
    bot: readBot(raw.bot),
  };
}

function readBot(raw: Partial<BotOptions> | undefined): BotOptions {
  const bot = { ...DEFAULTS.bot, ...raw };
  for (const k of SECRETS) bot[k] = typeof bot[k] === "string" ? reveal(bot[k]) : "";
  // Settings from before Postplant could run the bot: a bot that was set up was one to connect to.
  if (!raw?.mode && (raw?.url || raw?.token)) bot.mode = "remote";
  if (bot.mode !== "hosted" && bot.mode !== "remote") bot.mode = DEFAULTS.bot.mode;
  if (!Number.isInteger(bot.deleteAfterDays) || bot.deleteAfterDays < 1) bot.deleteAfterDays = DEFAULTS.bot.deleteAfterDays;
  return bot;
}

function readRecord(raw: (Partial<RecordOptions> & { hideDemoUi?: boolean }) | undefined): RecordOptions {
  const { hideDemoUi, ...rest } = raw ?? {};
  const hud = { ...DEFAULTS.record.hud, ...rest.hud };
  // Older settings had only this one switch.
  if (hideDemoUi === false && !rest.hud) hud.playbackBar = true;
  return { ...DEFAULTS.record, ...rest, hud, viewmodel: { ...DEFAULTS.record.viewmodel, ...rest.viewmodel } };
}

/** Recording settings one job may change (the rest, like folders and custom ffmpeg options, stay global). */
export type JobRecordOptions = Partial<Pick<RecordOptions, "resolution" | "width" | "height" | "stretch" | "fps" | "codec" | "encoder" | "rateMode" | "crf" | "videoKbps" | "maxClipMB" | "audioKbps" | "musicKit" | "musicRoundWin" | "trueView" | "hideGame" | "replaceClips">> & { hud?: Partial<HudOptions>; viewmodel?: Partial<ViewmodelOptions> };

/** Checks one job's recording changes; throws a readable error on anything else. */
export function checkJobRecord(raw: unknown): JobRecordOptions {
  if (raw == null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("Bad recording settings.");
  const out: Record<string, unknown> = {};
  const oneOf = (k: string, v: unknown, list: readonly unknown[]) => {
    if (!list.includes(v)) throw new Error(`Bad value for ${k}.`);
    out[k] = v;
  };
  const range = (k: string, v: unknown, lo: number, hi: number) => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) throw new Error(`${k} must be between ${lo} and ${hi}.`);
    out[k] = Math.round(v);
  };
  for (const [k, v] of Object.entries(raw)) {
    if (k === "resolution") oneOf(k, v, ["game", "fixed"]);
    else if (k === "width") range(k, v, 640, 7680);
    else if (k === "height") range(k, v, 480, 4320);
    else if (k === "fps") oneOf(k, v, [30, 60, 120]);
    else if (k === "codec") oneOf(k, v, ["h264", "hevc", "av1"]);
    else if (k === "stretch") oneOf(k, v, STRETCH_MODES);
    else if (k === "encoder") oneOf(k, v, ["cpu", "amf", "nvenc", "qsv"]);
    else if (k === "rateMode") oneOf(k, v, ["crf", "bitrate", "size"]);
    else if (k === "crf") range(k, v, 0, 51);
    else if (k === "videoKbps") range(k, v, 300, 500_000);
    else if (k === "maxClipMB") range(k, v, 1, 4000);
    else if (k === "audioKbps") range(k, v, 64, 512);
    else if (k === "musicKit" || k === "musicRoundWin" || k === "trueView" || k === "hideGame" || k === "replaceClips") oneOf(k, v, [true, false]);
    else if (k === "hud") {
      if (!v || typeof v !== "object") throw new Error("Bad on-screen settings.");
      const hud: Record<string, boolean> = {};
      for (const [hk, hv] of Object.entries(v)) {
        if (!(hk in DEFAULTS.record.hud) || typeof hv !== "boolean") throw new Error(`Bad on-screen setting ${hk}.`);
        hud[hk] = hv;
      }
      out.hud = hud;
    } else if (k === "viewmodel") {
      if (!v || typeof v !== "object") throw new Error("Bad viewmodel settings.");
      const vm: Record<string, unknown> = {};
      for (const [vk, vv] of Object.entries(v)) {
        if (vk === "custom" && typeof vv === "boolean") vm.custom = vv;
        else if (vk === "hand" && (vv === "own" || vv === "right" || vv === "left")) vm.hand = vv;
        else if (Object.hasOwn(VIEWMODEL_RANGE, vk) && typeof vv === "number" && Number.isFinite(vv)) {
          const [lo, hi] = VIEWMODEL_RANGE[vk as keyof typeof VIEWMODEL_RANGE];
          if (vv < lo || vv > hi) throw new Error(`Viewmodel ${vk} must be between ${lo} and ${hi}.`);
          vm[vk] = vv;
        } else throw new Error(`Bad viewmodel setting ${vk}.`);
      }
      out.viewmodel = vm;
    } else throw new Error(`${k} can't be changed per recording.`);
  }
  return out as JobRecordOptions;
}

/** The saved recording settings with one job's changes on top. */
export function withJobRecord(base: RecordOptions, job: JobRecordOptions | undefined): RecordOptions {
  return job ? { ...base, ...job, hud: { ...base.hud, ...job.hud }, viewmodel: { ...base.viewmodel, ...job.viewmodel } } : base;
}

/** A fresh copy of the default settings (for "Reset to defaults"). */
export function defaultSettings(): Config {
  return structuredClone(DEFAULTS);
}

/** Settings encrypted in config.json (see secrets.ts). */
const SECRETS = ["apiKey", "token"] as const;

// Encrypting takes a moment: one write at a time, so an earlier one can't land on a later one.
let writes: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const mine = writes.then(job);
  writes = mine.catch(() => {});
  return mine;
}

function readRaw(file: string): Partial<Config> {
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Config>) : {};
}

function writeRaw(cfg: Partial<Config>, file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".tmp", JSON.stringify(cfg, null, 2) + "\n");
  fs.renameSync(file + ".tmp", file);
}

/** Saves the settings, their keys encrypted. Throws, saving nothing, if Windows can't encrypt them. */
export function writeSettings(cfg: Config, file = CONFIG_FILE): Promise<void> {
  return inTurn(async () => {
    const bot = { ...cfg.bot };
    const before = readRaw(file).bot;
    for (const k of SECRETS) bot[k] = await seal(bot[k] ?? "", before?.[k]);
    writeRaw({ ...cfg, bot }, file);
  });
}

/** Saved keys this Windows account can't decrypt, by the name Settings has for them. */
export function unreadableKeys(file = CONFIG_FILE): string[] {
  const bot = readRaw(file).bot;
  const names = { apiKey: "API key", token: "bot token" };
  return SECRETS.filter((k) => bot?.[k] && !reveal(bot[k])).map((k) => names[k]);
}

/** Encrypts keys saved as plain text by versions before this. Returns true if there were any. */
export function encryptSavedKeys(file = CONFIG_FILE): Promise<boolean> {
  return inTurn(async () => {
    const raw = readRaw(file);
    const bot = raw.bot;
    const plain = SECRETS.filter((k) => typeof bot?.[k] === "string" && bot[k] && !isSealed(bot[k]));
    if (!bot || !plain.length) return false;
    for (const k of plain) bot[k] = await seal(bot[k]);
    writeRaw(raw, file);
    return true;
  });
}

export function loadConfig(file = CONFIG_FILE): Config {
  const cfg = readSettings(file);
  cfg.record.outDir = cfg.record.outDir === "clips" ? defaultClipsDir() : path.resolve(DATA, cfg.record.outDir);
  if (!cfg.watch.folders.length) cfg.watch.folders = [path.join(CS2_DIR, "game/csgo")];
  if (!cfg.linkedSteamId) cfg.linkedSteamId = steamAccount() ?? "";
  return cfg;
}

/** SteamID64 of the account last logged in to Steam on this PC, from Steam's loginusers.vdf. */
export function steamAccount(): string | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(STEAM, "config/loginusers.vdf"), "utf8");
  } catch {
    return null;
  }
  let best: { id: string; recent: boolean; time: number } | null = null;
  for (const m of text.matchAll(/"(7656\d{13})"\s*\{([^}]*)\}/g)) {
    const field = (name: string) => new RegExp(`"${name}"\\s*"([^"]*)"`, "i").exec(m[2]!)?.[1];
    const cand = { id: m[1]!, recent: field("MostRecent") === "1", time: Number(field("Timestamp") ?? 0) };
    if (!best || (cand.recent && !best.recent) || (cand.recent === best.recent && cand.time > best.time)) best = cand;
  }
  return best?.id ?? null;
}

/** The HLAE folder to use: the one set in Settings, one already in Tools\HLAE, or Democlip's own. */
export function resolveHlaeDir(opts: Pick<RecordOptions, "hlaeDir">): { dir: string; managed: boolean } {
  if (opts.hlaeDir) return { dir: path.resolve(opts.hlaeDir), managed: false };
  const own = path.join(os.homedir(), "Tools", "HLAE");
  if (fs.existsSync(path.join(own, "HLAE.exe"))) return { dir: own, managed: false };
  return { dir: path.join(TOOLS, "HLAE"), managed: true };
}
