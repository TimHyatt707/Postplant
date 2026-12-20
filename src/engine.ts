// The clipper as a long-running service: watches the demo folders, runs one job at a time
// (auto-clipping a new demo, or recording clips picked by hand), and reports what it is doing.
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { DATA, loadConfig, type Config } from "./config.ts";
import { buildPlan } from "./plan.ts";
import { demoMap } from "./parse.ts";
import { cs2Running, recordPlan, readLibraryIndex, type ClipRecord } from "./record.ts";
import type { Clip } from "./highlights.ts";
import { BOT_DEMOS, botEnabled, fetchNewBotDemos } from "./bot.ts";


export type JobStatus = "done" | "no-clips" | "failed" | "skipped";

export interface Job {
  status: JobStatus;
  at: number;
  attempts: number;
  map?: string;
  clips?: string[];
  error?: string;
}

interface WatchState {
  /** When watching first started: demos from before then are not clipped unless asked. */
  since: number;
  /** Keyed by the demo's full path. */
  jobs: Record<string, Job>;
  /** Watching on or off, remembered between runs. */
  watching?: boolean;
  /** Match ids already fetched from the match bot. */
  botFetched?: string[];
}

export type Phase = "idle" | "checking" | "planning" | "recording" | "waiting-cs2" | "stopping";

export interface Status {
  phase: Phase;
  watching: boolean;
  /** The demo being worked on. */
  demo: string | null;
  clip: { index: number; count: number; title: string } | null;
  queue: { demo: string; clips: number | "auto" }[];
  lastCheck: number | null;
  error: string | null;
  /** The match bot link: null when it's off. */
  bot: { ok: boolean; error: string | null; at: number } | null;
}

export interface DemoInfo {
  file: string;
  name: string;
  folder: string;
  size: number;
  mtime: number;
  map: string;
  job: Job | null;
  queued: boolean;
}

interface Task {
  demo: string;
  /** Clip ids to record; null = the automatic pick (watcher). */
  clipIds: string[] | null;
}

const STATE_FILE = path.join(DATA, "watch-state.json");
const MAX_ATTEMPTS = 3;
/** A demo changed this recently may still be downloading or copying. */
const SETTLE_MS = 60_000;

/** Each folder and its `replays` subfolder, like the 2D viewer watches them. */
export function demoDirs(folders: string[]): string[] {
  const dirs = new Set<string>();
  for (const f of folders) {
    for (const d of [f, path.join(f, "replays")]) {
      try {
        if (fs.statSync(d).isDirectory()) dirs.add(path.resolve(d));
      } catch {
        // missing
      }
    }
  }
  return [...dirs];
}

export class Engine extends EventEmitter {
  cfg: Config;
  private st: WatchState;
  private tasks: Task[] = [];
  private busy = false;
  private stopRequested = false;
  private wake: (() => void) | null = null;
  private logLines: string[] = [];
  status: Status;

  constructor() {
    super();
    this.cfg = loadConfig();
    this.st = this.loadState();
    this.status = { phase: "idle", watching: this.st.watching ?? false, demo: null, clip: null, queue: [], lastCheck: null, error: null, bot: null };
  }

  private loadState(): WatchState {
    try {
      return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as WatchState;
    } catch {
      return { since: Date.now(), jobs: {} };
    }
  }

  private saveState(): void {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(STATE_FILE + ".tmp", JSON.stringify(this.st, null, 2));
    fs.renameSync(STATE_FILE + ".tmp", STATE_FILE);
  }

  log(s: string): void {
    const line = `${new Date().toLocaleTimeString()} ${s}`;
    this.logLines.push(line);
    if (this.logLines.length > 500) this.logLines.splice(0, this.logLines.length - 500);
    console.log(line);
    this.emit("log", line);
  }

  recentLog(): string[] {
    return [...this.logLines];
  }

  private setStatus(patch: Partial<Status>): void {
    this.status = { ...this.status, ...patch, queue: this.tasks.map((t) => ({ demo: t.demo, clips: t.clipIds ? t.clipIds.length : "auto" })) };
    this.emit("status", this.status);
  }

  reloadConfig(): void {
    this.cfg = loadConfig();
    this.log("settings saved");
    if (!botEnabled(this.cfg)) this.setStatus({ bot: null });
    this.poke();
  }

  setWatching(on: boolean, backlog = 0): void {
    if (on && !this.st.watching && !Object.keys(this.st.jobs).length) this.st.since = Date.now();
    this.st.watching = on;
    this.saveState();
    this.log(on ? "watching for new demos" : "stopped watching");
    if (on && backlog) this.queueBacklog(backlog);
    this.setStatus({ watching: on });
    this.poke();
  }

  /** Clips the newest N demos that were skipped as old. */
  private queueBacklog(n: number): void {
    for (const d of this.listDemos().filter((d) => this.st.jobs[d.file]?.status === "skipped" || !this.st.jobs[d.file]).slice(0, n)) {
      delete this.st.jobs[d.file];
      this.tasks.push({ demo: d.file, clipIds: null });
    }
  }

  listDemos(): DemoInfo[] {
    const out: DemoInfo[] = [];
    const dirs = demoDirs(this.cfg.watch.folders);
    if (botEnabled(this.cfg) && fs.existsSync(BOT_DEMOS) && !dirs.includes(path.resolve(BOT_DEMOS))) dirs.push(path.resolve(BOT_DEMOS));
    for (const dir of dirs) {
      for (const name of fs.readdirSync(dir)) {
        if (!/\.dem$/i.test(name)) continue;
        const file = path.join(dir, name);
        try {
          const st = fs.statSync(file);
          out.push({ file, name, folder: dir, size: st.size, mtime: st.mtimeMs, map: demoMap(file, st.size, st.mtimeMs), job: this.st.jobs[file] ?? null, queued: this.tasks.some((t) => t.demo === file) });
        } catch {
          // gone between listing and stat
        }
      }
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  /** Every highlight in a demo, marking the ones already recorded. */
  planDemo(file: string): { map: string; linkedSteamId: string; players: { steamid: string; name: string }[]; clips: (Clip & { recorded: boolean })[] } {
    // Every player's highlights: the picker shows the linked account's first and the rest on request.
    const plan = buildPlan(file, { ...this.cfg, clipOthers: true }, {}, (s) => this.log(s));
    const recorded = new Set(this.library().filter((c) => c.demo === path.resolve(file)).map((c) => c.id));
    return { map: plan.map, linkedSteamId: this.cfg.linkedSteamId, players: plan.match.players, clips: plan.clips.map((c) => ({ ...c, recorded: recorded.has(c.id) })) };
  }

  enqueue(demo: string, clipIds: string[] | null): void {
    this.tasks.push({ demo, clipIds });
    this.log(`queued ${path.basename(demo)} (${clipIds ? `${clipIds.length} clips` : "automatic"})`);
    this.setStatus({});
    this.poke();
  }

  /** Stops after the clip being recorded; drops the queue. */
  stop(): void {
    this.tasks = [];
    if (this.busy) {
      this.stopRequested = true;
      this.setStatus({ phase: "stopping" });
    } else this.setStatus({});
  }

  library(): ClipRecord[] {
    const out: ClipRecord[] = [];
    const root = this.cfg.record.outDir;
    if (!fs.existsSync(root)) return out;
    // Clips saved without a match folder are indexed in the clips folder itself.
    for (const rec of readLibraryIndex(root)) if (fs.existsSync(path.join(root, rec.file))) out.push(rec);
    for (const d of fs.readdirSync(root)) {
      const dir = path.join(root, d);
      for (const rec of readLibraryIndex(dir)) if (fs.existsSync(path.join(dir, rec.file))) out.push({ ...rec, file: path.join(d, rec.file) });
    }
    return out.sort((a, b) => b.demoTime - a.demoTime || a.round - b.round);
  }

  deleteClip(rel: string): void {
    const root = path.resolve(this.cfg.record.outDir);
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep)) throw new Error("not a clip");
    fs.rmSync(file, { force: true });
    const dir = path.dirname(file);
    const list = readLibraryIndex(dir).filter((r) => r.file !== path.basename(file));
    fs.writeFileSync(path.join(dir, "clips.json"), JSON.stringify(list, null, 2));
    this.log(`deleted ${rel}`);
  }

  /** Forget a demo's result so the watcher clips it again. */
  forget(demo: string): void {
    delete this.st.jobs[demo];
    this.saveState();
    this.poke();
  }

  private poke(): void {
    this.wake?.();
  }

  /** New demos for the watcher: not seen before, settled, and not older than when watching began. */
  private scan(): void {
    for (const d of this.listDemos()) {
      const j = this.st.jobs[d.file];
      if (j && (j.status !== "failed" || j.attempts >= MAX_ATTEMPTS)) continue;
      if (Date.now() - d.mtime < SETTLE_MS || d.queued) continue;
      if (!j && d.mtime < this.st.since) {
        this.st.jobs[d.file] = { status: "skipped", at: Date.now(), attempts: 0 };
        continue;
      }
      this.tasks.push({ demo: d.file, clipIds: null });
    }
    this.saveState();
  }

  /** Fetches matches the bot downloaded since watching began. */
  private async syncBot(): Promise<void> {
    const fetched = new Set(this.st.botFetched ?? []);
    try {
      const got = await fetchNewBotDemos(this.cfg, this.st.since, fetched, (s) => this.log(s));
      if (got.length) {
        this.st.botFetched = [...fetched, ...got];
        this.saveState();
      }
      this.setStatus({ bot: { ok: true, error: null, at: Date.now() } });
    } catch (e) {
      const error = (e as Error).message;
      if (this.status.bot?.error !== error) this.log(`match bot: ${error}`);
      this.setStatus({ bot: { ok: false, error, at: Date.now() } });
    }
  }

  private async runTask(t: Task): Promise<void> {
    const prev = this.st.jobs[t.demo];
    this.setStatus({ phase: "planning", demo: t.demo, clip: null, error: null });
    try {
      const plan = buildPlan(t.demo, this.cfg, { max: t.clipIds ? 0 : this.cfg.watch.maxClipsPerMatch }, (s) => this.log(s));
      if (t.clipIds) plan.clips = plan.clips.filter((c) => t.clipIds!.includes(c.id));
      this.log(`${path.basename(t.demo)}: ${plan.map}, ${plan.clips.length} clips`);
      const job: Job = { status: "no-clips", at: Date.now(), attempts: 0, map: plan.map };
      if (plan.clips.length) {
        this.setStatus({ phase: "recording" });
        job.clips = await recordPlan(plan, this.cfg.record, (s) => this.log(`  ${s}`), {
          onClip: (index, count, clip) => this.setStatus({ clip: { index, count, title: clip.title } }),
          shouldStop: () => this.stopRequested,
        });
        job.status = "done";
      }
      this.st.jobs[t.demo] = job;
      // The bot keeps its own copy of the demo.
      if (this.cfg.bot.deleteDemos && path.dirname(path.resolve(t.demo)) === path.resolve(BOT_DEMOS) && !this.stopRequested) {
        fs.rmSync(t.demo, { force: true });
        this.log(`match bot: deleted the fetched demo ${path.basename(t.demo)}`);
      }
    } catch (e) {
      const attempts = (prev?.attempts ?? 0) + 1;
      const error = (e as Error).message;
      this.st.jobs[t.demo] = { status: "failed", at: Date.now(), attempts, error };
      this.log(`${path.basename(t.demo)}: failed (${attempts}/${MAX_ATTEMPTS}): ${error}`);
      this.setStatus({ error });
    }
    this.saveState();
    this.emit("library");
  }

  async run(): Promise<never> {
    let nextCheck = 0;
    for (;;) {
      if (this.st.watching && Date.now() >= nextCheck) {
        this.setStatus({ phase: "checking" });
        if (botEnabled(this.cfg)) await this.syncBot();
        try {
          this.scan();
        } catch (e) {
          this.log(`check failed: ${(e as Error).message}`);
        }
        nextCheck = Date.now() + this.cfg.watch.pollMinutes * 60_000;
        this.setStatus({ lastCheck: Date.now() });
      }
      while (this.tasks.length) {
        // Never take over CS2 while someone is playing.
        if (cs2Running()) {
          if (this.status.phase !== "waiting-cs2") this.log("CS2 is open: waiting until it closes");
          this.setStatus({ phase: "waiting-cs2" });
          break;
        }
        const t = this.tasks.shift()!;
        this.busy = true;
        await this.runTask(t);
        this.busy = false;
        if (this.stopRequested) {
          this.stopRequested = false;
          this.tasks = [];
        }
      }
      this.setStatus({ phase: this.tasks.length ? "waiting-cs2" : "idle", demo: null, clip: null });
      // Sleep until the next check, a poke, or 15 s when waiting for CS2 to close.
      await new Promise<void>((resolve) => {
        const ms = this.tasks.length ? 15_000 : this.st.watching ? Math.max(1000, nextCheck - Date.now()) : 3_600_000;
        const t = setTimeout(resolve, ms);
        this.wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
      this.wake = null;
    }
  }
}

