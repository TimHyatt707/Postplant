// Clips every new match the match bot downloads (over its API) or that shows up in a watched folder.
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ROOT, type Config } from "./config.ts";
import { buildPlan } from "./plan.ts";
import { cs2Running, recordPlan } from "./record.ts";
import { sleep } from "./netcon.ts";

interface BotMatch {
  matchId: string;
  status: string;
  matchTime: number | null;
  map: string | null;
  name: string | null;
  players: string[];
}

interface BotStatus {
  players: { steamId: string }[];
  matches: BotMatch[];
}

type JobStatus = "done" | "no-clips" | "failed" | "skipped";

interface Job {
  status: JobStatus;
  at: number;
  attempts: number;
  /** Where the demo came from: "bot" or a folder path. */
  source: string;
  map?: string;
  clips?: string[];
  error?: string;
}

interface WatchState {
  /** When the watcher first ran: older matches are not clipped unless asked (--backlog). */
  since: number;
  /** Keyed by bot match id, or "file:<path>" for folder demos. */
  jobs: Record<string, Job>;
}

const STATE_FILE = path.join(ROOT, "watch-state.json");
const DOWNLOADS = path.join(ROOT, "cache", "demos");
const MAX_ATTEMPTS = 3;

function loadState(): WatchState {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as WatchState;
  } catch {
    return { since: Date.now(), jobs: {} };
  }
}

function saveState(st: WatchState): void {
  fs.writeFileSync(STATE_FILE + ".tmp", JSON.stringify(st, null, 2));
  fs.renameSync(STATE_FILE + ".tmp", STATE_FILE);
}

const log = (s: string) => console.log(`${new Date().toLocaleTimeString()} ${s}`);

async function bot(cfg: Config, route: string): Promise<Response> {
  const res = await fetch(`${cfg.watch.botUrl}${route}`, { headers: { Authorization: `Bearer ${cfg.watch.botToken}` } });
  if (!res.ok) throw new Error(`bot ${route}: HTTP ${res.status}`);
  return res;
}

async function downloadDemo(cfg: Config, m: BotMatch): Promise<string> {
  fs.mkdirSync(DOWNLOADS, { recursive: true });
  const file = path.join(DOWNLOADS, m.name ?? `${m.matchId}.dem`);
  if (fs.existsSync(file)) return file;
  const res = await bot(cfg, `/api/demos/${m.matchId}`);
  if (!res.body) throw new Error("empty demo download");
  await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(file + ".part"));
  fs.renameSync(file + ".part", file);
  return file;
}

interface Candidate {
  key: string;
  source: string;
  /** Followed players in the match (from the bot), if known. */
  players: string[];
  /** When the match was played or the file appeared. */
  time: number;
  label: string;
  demo: () => Promise<string>;
  downloaded: boolean;
}

async function candidates(cfg: Config, followed: string[]): Promise<Candidate[]> {
  const out: Candidate[] = [];
  if (cfg.watch.botUrl) {
    const status = (await (await bot(cfg, "/api/status")).json()) as BotStatus;
    followed.push(...status.players.map((p) => p.steamId).filter((s) => !followed.includes(s)));
    for (const m of status.matches) {
      if (m.status !== "downloaded") continue;
      out.push({
        key: m.matchId,
        source: "bot",
        players: m.players,
        time: m.matchTime ?? 0,
        label: `${m.map ?? "match"} ${m.matchId}`,
        demo: () => downloadDemo(cfg, m),
        downloaded: true,
      });
    }
  }
  for (const dir of cfg.watch.folders) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!/\.dem$/i.test(name)) continue;
      const file = path.join(dir, name);
      // Still being written (a download or copy in progress): next time.
      if (Date.now() - fs.statSync(file).mtimeMs < 60_000) continue;
      out.push({
        key: `file:${path.resolve(file)}`,
        source: dir,
        players: [],
        time: fs.statSync(file).mtimeMs,
        label: name,
        demo: async () => file,
        downloaded: false,
      });
    }
  }
  return out;
}

async function clipOne(cfg: Config, c: Candidate, followed: string[]): Promise<Job> {
  const demo = await c.demo();
  // Focus: the linked account; with clipAllFollowed, every followed player who was in the match.
  const inMatch = c.players.length ? c.players : followed;
  const focus = cfg.watch.clipAllFollowed
    ? [cfg.linkedSteamId, ...inMatch.filter((s) => s !== cfg.linkedSteamId)]
    : [inMatch.includes(cfg.linkedSteamId) || !c.players.length ? cfg.linkedSteamId : inMatch[0]!];
  const plan = await buildPlan(demo, cfg, { focus, max: cfg.watch.maxClipsPerMatch });
  const present = new Set(plan.replay.players.map((p) => p.steamid));
  plan.clips = plan.clips.filter((cl) => present.has(cl.steamid) && focus.includes(cl.steamid));
  log(`${c.label}: ${plan.map}, ${plan.clips.length} clips`);
  const job: Job = { status: "no-clips", at: Date.now(), attempts: 0, source: c.source, map: plan.map };
  if (plan.clips.length) {
    job.clips = await recordPlan(plan, cfg.record, (s) => log(`  ${s}`));
    job.status = "done";
  }
  if (c.downloaded && cfg.watch.deleteDownloadedDemos) fs.rmSync(demo, { force: true });
  return job;
}

export async function watch(cfg: Config, opts: { once?: boolean; backlog?: number } = {}): Promise<void> {
  if (!cfg.watch.botUrl && !cfg.watch.folders.length) throw new Error("nothing to watch: set watch.botUrl (and botToken) or watch.folders in config.json");
  if (cfg.watch.botUrl && !cfg.watch.botToken) throw new Error("watch.botToken (or AUTOCLIP_BOT_TOKEN) is needed for the bot");
  const st = loadState();
  saveState(st);
  log(`watching ${[cfg.watch.botUrl && `bot ${cfg.watch.botUrl}`, ...cfg.watch.folders].filter(Boolean).join(", ")}`);
  let backlog = opts.backlog ?? 0;
  for (;;) {
    try {
      const followed: string[] = [];
      const all = await candidates(cfg, followed);
      if (!cfg.linkedSteamId) cfg.linkedSteamId = followed[0] ?? "";
      // Newest first; matches from before the watcher started only as backlog.
      all.sort((a, b) => b.time - a.time);
      const todo = all.filter((c) => {
        const j = st.jobs[c.key];
        if (j && (j.status !== "failed" || j.attempts >= MAX_ATTEMPTS)) return false;
        if (c.time && c.time < st.since && !j) {
          if (backlog > 0) {
            backlog--;
            return true;
          }
          st.jobs[c.key] = { status: "skipped", at: Date.now(), attempts: 0, source: c.source };
          return false;
        }
        return true;
      });
      saveState(st);
      for (const c of todo) {
        // Never take over CS2 while someone is playing.
        if (cs2Running()) {
          log("CS2 is open: waiting until it closes");
          break;
        }
        const prev = st.jobs[c.key];
        try {
          st.jobs[c.key] = await clipOne(cfg, c, followed);
        } catch (e) {
          const attempts = (prev?.attempts ?? 0) + 1;
          st.jobs[c.key] = { status: "failed", at: Date.now(), attempts, source: c.source, error: (e as Error).message };
          log(`${c.label}: failed (${attempts}/${MAX_ATTEMPTS}): ${(e as Error).message}`);
        }
        saveState(st);
      }
    } catch (e) {
      log(`check failed: ${(e as Error).message}`);
    }
    if (opts.once) return;
    await sleep(cfg.watch.pollMinutes * 60_000);
  }
}
