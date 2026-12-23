import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../config.ts";
import type { Kill, Match, Round } from "../parse.ts";
import { prepareSourceParser } from "./prepare.ts";

type ParsedMatch = Omit<Match, "version" | "source">;
let launcher: string | undefined;

async function parseInSandbox(mode: "header" | "match", demo: string): Promise<unknown> {
  if (!launcher) {
    const bundled = path.join(ROOT, "parser", "Launcher.exe");
    launcher = fs.existsSync(bundled) ? bundled : prepareSourceParser(ROOT);
  }
  const exe = launcher;
  const options = {
    encoding: "utf8" as const,
    windowsHide: true,
    timeout: mode === "header" ? 10_000 : 185_000,
    maxBuffer: mode === "header" ? 64 * 1024 : 32 * 1024 * 1024,
  };
  // Ending the launcher ends its worker too (its job object closes with it).
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(exe, [mode, path.resolve(demo)], options, (error, out, stderr) => {
      if (!error) return resolve(out);
      const why = error.killed ? "the parser took too long or returned too much" : typeof error.code === "number" ? `exited with code ${error.code}` : error.code;
      reject(new Error(stderr.trim().slice(0, 500) || `Windows demo parser sandbox: ${why ?? error.message}.`));
    });
  });
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error("The demo parser returned invalid JSON.");
  }
}

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === "string";
const steamId = (value: unknown): value is string => string(value) && /^\d{1,20}$/.test(value);

function isKill(value: unknown): value is Kill {
  if (!object(value)) return false;
  return [value.tick, value.attackerTeam, value.victimTeam].every(Number.isSafeInteger) &&
    (value.attacker === null || steamId(value.attacker)) && (value.victim === "" || steamId(value.victim)) &&
    string(value.weapon) && typeof value.victimFlash === "number" && Number.isFinite(value.victimFlash) &&
    [value.headshot, value.wallbang, value.throughSmoke, value.noscope, value.attackerBlind].every((flag) => typeof flag === "boolean");
}

function isPlayerTable(value: unknown): boolean {
  return object(value) && Object.entries(value).every(([key, number]) => steamId(key) && Number.isSafeInteger(number));
}

function isRound(value: unknown): value is Round {
  if (!object(value)) return false;
  return [value.number, value.startTick, value.freezeEndTick, value.endTick, value.lastTick, value.winner].every(Number.isSafeInteger) &&
    string(value.reason) && Array.isArray(value.kills) && value.kills.every(isKill) &&
    Array.isArray(value.defuses) && value.defuses.every((defuse: unknown) => object(defuse) && Number.isSafeInteger(defuse.tick) && steamId(defuse.steamid)) &&
    Array.isArray(value.alive) && value.alive.every(steamId) && isPlayerTable(value.teams) && isPlayerTable(value.slots);
}

function isMatch(value: unknown): value is ParsedMatch {
  return object(value) && string(value.map) && value.tickRate === 64 && Array.isArray(value.rounds) && value.rounds.every(isRound) &&
    Array.isArray(value.players) && value.players.every((player: unknown) => object(player) && steamId(player.steamid) && string(player.name));
}

export async function sandboxHeader(demo: string): Promise<string> {
  const value = await parseInSandbox("header", demo);
  if (!string(value)) throw new Error("The demo parser returned an invalid map name.");
  return value;
}

export async function sandboxMatch(demo: string): Promise<ParsedMatch> {
  const value = await parseInSandbox("match", demo);
  if (!isMatch(value)) throw new Error("The demo parser returned an invalid match.");
  return value;
}
