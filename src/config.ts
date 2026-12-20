import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export interface IncludeOptions {
  /** Rounds where the player got at least `minMultiKill` kills. */
  multiKills: boolean;
  minMultiKill: number;
  /** Rounds the player won as the last one alive against at least `minClutch` enemies. */
  clutches: boolean;
  minClutch: number;
  /** Wallbangs, noscopes, through-smoke, blind kills, quick headshot chains. */
  specialKills: boolean;
  /** Every kill, each its own clip. Off by default. */
  allKills: boolean;
  /** Deaths worth a laugh: team kills, dying blind, first death of a lost round with no damage. */
  lowlights: boolean;
}

export interface Config {
  /** The 2D viewer checkout, whose parser this reuses. */
  viewerDir: string;
  /** The account clips focus on. Empty: the first player in the match bot's state. */
  linkedSteamId: string;
  /** The match bot's state.json, read for the linked account and its demo folder. */
  botStateFile: string;
  /** Also clip other players' highlights (each tagged with whose they are). */
  clipOthers: boolean;
  include: IncludeOptions;
  padBeforeSec: number;
  padAfterSec: number;
  /** Kills in one highlight further apart than this become separate parts, stitched together. */
  stitchGapSec: number;
  record: RecordOptions;
}

export interface RecordOptions {
  /** Empty: %USERPROFILE%/Tools/HLAE. */
  hlaeDir: string;
  /** Empty: found under the default Steam library. */
  cs2Exe: string;
  netconPort: number;
  outDir: string;
  /**
   * "game": record at the player's own in-game resolution and aspect ratio (4:3 stretched, low res...).
   * "fixed": switch CS2 to width x height for the recording (their settings are put back afterwards).
   */
  resolution: "game" | "fixed";
  width: number;
  height: number;
  fps: number;
  /** x264 quality, lower = better and bigger. */
  crf: number;
  /** Hide the demo playback bar. */
  hideDemoUi: boolean;
}

const DEFAULTS: Config = {
  viewerDir: "../cs2-2d-viewer",
  linkedSteamId: "",
  botStateFile: "../cs2-2d-viewer/match-bot/data/state.json",
  clipOthers: false,
  include: {
    multiKills: true,
    minMultiKill: 3,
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
    cs2Exe: "",
    netconPort: 2121,
    outDir: "clips",
    resolution: "game",
    width: 1920,
    height: 1080,
    fps: 60,
    crf: 20,
    hideDemoUi: true,
  },
};

export function loadConfig(file = path.join(ROOT, "config.json")): Config {
  const raw = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Config>) : {};
  const cfg: Config = { ...DEFAULTS, ...raw, include: { ...DEFAULTS.include, ...raw.include }, record: { ...DEFAULTS.record, ...raw.record } };
  cfg.record.outDir = path.resolve(ROOT, cfg.record.outDir);
  cfg.viewerDir = path.resolve(ROOT, cfg.viewerDir);
  cfg.botStateFile = path.resolve(ROOT, cfg.botStateFile);
  if (!cfg.linkedSteamId) cfg.linkedSteamId = botLinkedAccounts(cfg)[0] ?? "";
  return cfg;
}

/** SteamID64s the match bot watches, in the order they were added. */
export function botLinkedAccounts(cfg: Pick<Config, "botStateFile">): string[] {
  try {
    const state = JSON.parse(fs.readFileSync(cfg.botStateFile, "utf8")) as { players?: { steamId: string }[] };
    return (state.players ?? []).map((p) => p.steamId);
  } catch {
    return [];
  }
}
