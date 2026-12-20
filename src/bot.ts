// Optional link to the match bot (the one the CS2 2D viewer sets up): new matches it has downloaded
// are fetched into a folder of their own, which the watcher then clips like any other demo folder.
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DATA, type Config } from "./config.ts";

export interface BotMatch {
  matchId: string;
  status: string;
  /** Milliseconds. */
  matchTime: number | null;
  map: string | null;
  name: string | null;
  size: number | null;
  players: string[];
}

export interface BotStatus {
  connected: boolean;
  players: { steamId: string }[];
  matches: BotMatch[];
}

/** Where demos fetched from the bot go. */
export const BOT_DEMOS = path.join(DATA, "bot-demos");

export function botEnabled(cfg: Config): boolean {
  return cfg.bot.enabled && !!cfg.bot.url && !!cfg.bot.token;
}

function base(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

async function call(url: string, token: string, route: string, timeoutMs = 10_000): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${base(url)}${route}`, { headers: { Authorization: `Bearer ${token.trim()}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    throw new Error(`Can't reach the bot at ${base(url)}${cause ? ` (${cause})` : ""}. Is it running, and is the address right?`);
  }
  if (res.status === 401) {
    // A Steam Web API key (32 hex characters) is the usual mix-up.
    const hint = /^[0-9A-F]{32}$/.test(token.trim()) ? " That looks like a Steam Web API key; the bot wants its own BOT_TOKEN." : "";
    throw new Error(`The bot refused the token.${hint}`);
  }
  if (!res.ok) throw new Error(`The bot answered ${res.status} for ${route}.`);
  return res;
}

export async function botStatus(url: string, token: string): Promise<BotStatus> {
  return (await (await call(url, token, "/api/status")).json()) as BotStatus;
}

/**
 * Downloads the bot's demos of matches played since `since` that weren't fetched before.
 * Returns the match ids fetched; each file's date is set to when the match was played.
 */
export async function fetchNewBotDemos(cfg: Config, since: number, fetched: Set<string>, log: (s: string) => void, limit = Infinity): Promise<string[]> {
  const status = await botStatus(cfg.bot.url, cfg.bot.token);
  const got: string[] = [];
  const matches = status.matches
    .filter((m) => m.status === "downloaded" && !fetched.has(m.matchId) && m.matchTime && m.matchTime >= since)
    .sort((a, b) => (b.matchTime ?? 0) - (a.matchTime ?? 0))
    .slice(0, limit);
  for (const m of matches) {
    fs.mkdirSync(BOT_DEMOS, { recursive: true });
    const name = (m.name ?? `match_${m.matchId}.dem`).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
    const file = path.join(BOT_DEMOS, name);
    log(`match bot: fetching ${name}`);
    const res = await call(cfg.bot.url, cfg.bot.token, `/api/demos/${m.matchId}`, 600_000);
    if (!res.body) throw new Error("The bot sent an empty demo.");
    await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(file + ".part"));
    fs.renameSync(file + ".part", file);
    const t = new Date(m.matchTime ?? Date.now());
    fs.utimesSync(file, t, t);
    got.push(m.matchId);
  }
  return got;
}
