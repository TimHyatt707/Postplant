// Optional link to the match bot (github.com/noman1000/cs2-match-bot): either one Postplant runs
// itself (bot-host.ts) or one running elsewhere, reached by address and token. New matches it has
// downloaded land in a folder of their own, which the watcher then clips like any other demo folder.
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { askBot, type BotAnswer, type BotRequest, WrongToken } from "./bot-connection.ts";
import { botHost, type HostSettings } from "./bot-host.ts";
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
  /** Whether the connection to the bot is encrypted. */
  encrypted: boolean;
  players: { steamId: string }[];
  matches: BotMatch[];
}

/** Where demos fetched from the bot go. */
export const BOT_DEMOS = path.join(DATA, "bot-demos");

export function botEnabled(cfg: Config): boolean {
  if (!cfg.bot.enabled) return false;
  return cfg.bot.mode === "hosted" ? !!cfg.bot.apiKey.trim() : !!cfg.bot.url && !!cfg.bot.token;
}

export interface BotLink {
  url: string;
  token: string;
}

/** Where to reach the bot the settings point at. Throws a readable error when it can't be reached. */
export function botLink(cfg: Config): BotLink {
  if (cfg.bot.mode !== "hosted") return { url: cfg.bot.url, token: cfg.bot.token };
  const link = botHost.link();
  if (!link) throw new Error(botHost.status().error ?? "The match bot in Postplant isn't running.");
  return link;
}

/** What Postplant runs the bot with, when it runs it; null when it doesn't. */
export function hostSettings(cfg: Config, otherDirs: string[] = []): HostSettings | null {
  if (!cfg.bot.enabled || cfg.bot.mode !== "hosted") return null;
  return { apiKey: cfg.bot.apiKey, pollMinutes: cfg.bot.pollMinutes, demosDir: BOT_DEMOS, otherDirs };
}

function base(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

async function call({ url, token }: BotLink, route: string, req: BotRequest = {}): Promise<BotAnswer> {
  let answer: BotAnswer | null = null;
  try {
    answer = await askBot(base(url), token.trim(), route, req);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? (e as { cause?: { code?: string } }).cause?.code;
    const network = typeof code === "string" || (e as Error).name === "TimeoutError" || e instanceof TypeError;
    if (network) throw new Error(`Can't reach the bot at ${base(url)}${typeof code === "string" ? ` (${code})` : ""}. Is it running, and is the address right?`);
    if (!(e instanceof WrongToken)) throw e;
  }
  if (!answer || answer.res.status === 401) {
    // A Steam Web API key (32 hex characters) is the usual mix-up.
    const hint = /^[0-9A-F]{32}$/.test(token.trim()) ? " That looks like a Steam Web API key; the bot wants its own BOT_TOKEN." : "";
    throw new Error(`The bot refused the token.${hint}`);
  }
  const { res } = answer;
  if (!res.ok) {
    const said = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
    throw new Error(said ?? `The bot answered ${res.status} for ${route}.`);
  }
  return answer;
}

export async function botStatus(link: BotLink): Promise<BotStatus> {
  const { res, encrypted } = await call(link, "/api/status");
  return { ...((await res.json()) as BotStatus), encrypted };
}

/** The bot routes Settings may use to manage it (logging in, players, backfill, check now). */
const MANAGE = [/^POST \/api\/check$/, /^POST \/api\/players$/, /^DELETE \/api\/players\/\d{17}$/, /^POST \/api\/backfill$/, /^POST \/api\/login(\/code|\/cancel)?$/];

/** Passes one management request from Settings on to the bot and returns its answer. */
export async function manageBot(cfg: Config, method: string, route: string, body: unknown): Promise<unknown> {
  if (!MANAGE.some((re) => re.test(`${method} ${route}`))) throw new Error("Not a bot management request.");
  // A password login waits for Steam, which can take a while.
  const { res } = await call(botLink(cfg), route, { method, body: body ?? {}, timeoutMs: 60_000, secret: route.startsWith("/api/login") });
  return res.json();
}

/**
 * Downloads the bot's demos of matches played since `since` that weren't fetched before.
 * Returns the match ids fetched; each file's date is set to when the match was played.
 */
export async function fetchNewBotDemos(cfg: Config, since: number, fetched: Set<string>, log: (s: string) => void, limit = Infinity): Promise<string[]> {
  const link = botLink(cfg);
  const status = await botStatus(link);
  const got: string[] = [];
  const matches = status.matches
    .filter((m) => m.status === "downloaded" && !fetched.has(m.matchId) && m.matchTime && m.matchTime >= since)
    .sort((a, b) => (b.matchTime ?? 0) - (a.matchTime ?? 0))
    .slice(0, limit);
  for (const m of matches) {
    // The bot Postplant runs saves its demos right into BOT_DEMOS (or found one in another demo
    // folder), so there's nothing to fetch; one that's missing was deleted on purpose.
    if (cfg.bot.mode === "hosted") {
      got.push(m.matchId);
      continue;
    }
    fs.mkdirSync(BOT_DEMOS, { recursive: true });
    const name = (m.name ?? `match_${m.matchId}.dem`).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
    const file = path.join(BOT_DEMOS, name);
    // A bot may share this folder.
    if (m.size && fs.existsSync(file) && fs.statSync(file).size === m.size) {
      got.push(m.matchId);
      continue;
    }
    log(`match bot: fetching ${name}`);
    const { res } = await call(link, `/api/demos/${m.matchId}`, { timeoutMs: 600_000 });
    if (!res.body) throw new Error("The bot sent an empty demo.");
    await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(file + ".part"));
    fs.renameSync(file + ".part", file);
    const t = new Date(m.matchTime ?? Date.now());
    fs.utimesSync(file, t, t);
    got.push(m.matchId);
  }
  return got;
}
