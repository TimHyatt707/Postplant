// The clipper as a long-running service: watches the demo folders, runs one job at a time
// (auto-clipping a new demo, or recording clips picked by hand), and reports what it is doing.
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { DATA, encryptSavedKeys, loadConfig, unreadableKeys, resolveHlaeDir, withJobRecord, type Config, type JobRecordOptions } from "./config.ts";
import { hasFfmpeg, installFfmpeg, installHlae, installedVersion, latestHlae, newer, type Release } from "./hlae.ts";
import { buildPlan, type BuiltPlan } from "./plan.ts";
import { demoMap, demoPlayedAt } from "./parse.ts";
import { cs2Running, recordPlan, readLibraryIndex, type ClipRecord } from "./record.ts";
import { editedClip, type Clip, type ClipEdit } from "./highlights.ts";
import { APP_KIND, APP_VERSION, canSelfUpdate, installApp, latestApp, type AppRelease } from "./update.ts";
import { BOT_DEMOS, botEnabled, fetchNewBotDemos, hostSettings } from "./bot.ts";
import { botHost } from "./bot-host.ts";
import { oldDemos, recycle } from "./delete-demo.ts";
import { Cs2Viewer, viewTarget, type ViewerStatus } from "./open-cs2.ts";
import { adoptCarriedOverJobs } from "./carry-over.ts";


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

export type Phase = "idle" | "checking" | "planning" | "recording" | "waiting-cs2" | "stopping" | "hlae";

export interface HlaeStatus {
  dir: string;
  /** HLAE is managed by Postplant. */
  managed: boolean;
  /** Installed version, null when HLAE isn't there. */
  version: string | null;
  ffmpeg: boolean;
  /** Newest release on GitHub, once checked. */
  latest: string | null;
  page: string | null;
  checkedAt: number | null;
  /** What's being done right now ("Downloading HLAE 2.194.0: 40% of 9 MB"). */
  busy: string | null;
  error: string | null;
}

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
  hlae: HlaeStatus;
  app: AppStatus;
  /** A demo open in CS2 ("Open in CS2"). */
  viewer: ViewerStatus | null;
}

export interface AppStatus {
  version: string;
  kind: "installed" | "portable" | "source";
  /** One click can install the update (not from source). */
  canInstall: boolean;
  latest: string | null;
  page: string | null;
  checkedAt: number | null;
  busy: string | null;
  error: string | null;
}

export interface DemoInfo {
  file: string;
  name: string;
  folder: string;
  size: number;
  mtime: number;
  /** When the match was played (falls back to mtime). */
  playedAt: number;
  map: string;
  /** Downloaded by the match bot. */
  fromBot: boolean;
  /** Clips of it that are in the clips folder now (deleted ones don't count). */
  clips: number;
  job: Job | null;
  queued: boolean;
}

interface Task {
  demo: string;
  /** Clip ids to record; null = the automatic pick (watcher). */
  clipIds: string[] | null;
  /** Clips set by hand on the timeline. */
  edits?: ClipEdit[];
  /** Recording settings changed for this job only. */
  record?: JobRecordOptions;
}

/** A round as the timeline draws it. */
export interface TimelineRound {
  number: number;
  startTick: number;
  freezeEndTick: number;
  endTick: number;
  lastTick: number;
  winner: number;
  teams: Record<string, number>;
  kills: { tick: number; attacker: string | null; victim: string; weapon: string; headshot: boolean }[];
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + "s"}`;
const STATE_FILE = path.join(DATA, "watch-state.json");
const MAX_ATTEMPTS = 3;
/** A demo changed this recently may still be downloading or copying. */
const SETTLE_MS = 60_000;
/** Old demos are first looked for this long after starting or changing the settings, so there's time to change the days. */
const CLEANUP_DELAY_MS = 10 * 60_000;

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
    this.status = { phase: "idle", watching: this.st.watching ?? false, demo: null, clip: null, queue: [], lastCheck: null, error: null, bot: null, hlae: this.localHlae(), app: { version: APP_VERSION, kind: APP_KIND, canInstall: canSelfUpdate(), latest: null, page: null, checkedAt: null, busy: null, error: null }, viewer: null };
  }

  private appRelease: AppRelease | null = null;
  private nextAppCheck = Date.now() + 15_000;
  private updatingApp = false;
  private loggedApp = "";

  private setApp(patch: Partial<AppStatus>): void {
    this.setStatus({ app: { ...this.status.app, ...patch } });
  }

  /** Looks for a new Postplant release (once a day, or from the page). */
  async checkApp(): Promise<AppStatus> {
    try {
      this.appRelease = await latestApp();
      this.setApp({ latest: this.appRelease.version, page: this.appRelease.page, checkedAt: Date.now(), error: null });
      if (newer(this.appRelease.version, APP_VERSION) && this.loggedApp !== this.appRelease.version && (this.loggedApp = this.appRelease.version)) this.log(`Postplant ${this.appRelease.version} is out (this is ${APP_VERSION})`);
    } catch (e) {
      this.setApp({ checkedAt: Date.now(), error: `Couldn't check for Postplant updates: ${(e as Error).message}` });
    }
    this.nextAppCheck = Date.now() + 24 * 3_600_000;
    return this.status.app;
  }

  /** Downloads and installs the newest release, then exits so the app can be replaced and restarted. */
  async updateApp(): Promise<void> {
    if (!canSelfUpdate()) throw new Error("Running from source: update with git pull.");
    if (this.busy || this.status.phase === "hlae") throw new Error("Postplant is busy; update once it has finished.");
    if (cs2Running()) throw new Error("Close CS2 first.");
    if (this.updatingApp) throw new Error("Already updating.");
    this.updatingApp = true;
    try {
      const rel = this.appRelease ?? (this.appRelease = await latestApp());
      if (!newer(rel.version, APP_VERSION)) throw new Error(`Already up to date (${APP_VERSION}).`);
      // Nothing new starts while the download runs.
      const watching = this.st.watching;
      this.tasks = [];
      this.log(`updating Postplant ${APP_VERSION} -> ${rel.version}`);
      await installApp(rel, (busy) => this.setApp({ busy }));
      this.setApp({ busy: `Installing Postplant ${rel.version}. It will restart automatically.` });
      this.st.watching = watching;
      this.saveState();
      setTimeout(() => process.exit(0), 800);
    } catch (e) {
      this.updatingApp = false;
      this.setApp({ busy: null, error: (e as Error).message });
      throw e;
    }
  }

  private latestRelease: Release | null = null;
  private nextHlaeCheck = Date.now() + 5_000;
  /** Install or update asked for in the page (runs even with automatic updates off). */
  private hlaeAsked = false;

  private localHlae(prev?: HlaeStatus): HlaeStatus {
    const { dir, managed } = resolveHlaeDir(this.cfg.record);
    return {
      dir,
      managed,
      version: installedVersion(dir),
      ffmpeg: hasFfmpeg(dir),
      latest: prev?.latest ?? null,
      page: prev?.page ?? null,
      checkedAt: prev?.checkedAt ?? null,
      busy: null,
      error: prev?.error ?? null,
    };
  }

  private setHlae(patch: Partial<HlaeStatus>): void {
    this.setStatus({ hlae: { ...this.status.hlae, ...patch } });
  }

  /** Look for a new HLAE now (the page's Check button). */
  async checkHlae(): Promise<HlaeStatus> {
    try {
      this.latestRelease = await latestHlae();
      this.setHlae({ latest: this.latestRelease.version, page: this.latestRelease.page, checkedAt: Date.now(), error: null });
    } catch (e) {
      this.setHlae({ checkedAt: Date.now(), error: `Couldn't check for HLAE updates: ${(e as Error).message}` });
    }
    this.nextHlaeCheck = Date.now() + 24 * 3_600_000;
    this.poke();
    return this.status.hlae;
  }

  /** Install HLAE (and ffmpeg) or update it, as soon as CS2 isn't running. */
  askHlae(): void {
    this.hlaeAsked = true;
    this.poke();
  }

  /** Checks once a day; installs or updates when wanted, between jobs and never while CS2 is open. */
  private async maintainHlae(): Promise<void> {
    if (Date.now() >= this.nextHlaeCheck) await this.checkHlae();
    const h = this.status.hlae;
    const wanted = this.hlaeAsked || this.cfg.record.hlaeAutoUpdate;
    const needHlae = !h.version || (!!this.latestRelease && h.version !== "unknown" && newer(this.latestRelease.version, h.version));
    const needFfmpeg = !h.ffmpeg;
    if (!wanted || (!needHlae && !needFfmpeg)) return (this.hlaeAsked = false), undefined;
    if (cs2Running()) return; // HLAE's files are in use while CS2 runs through it; try again later.
    this.hlaeAsked = false;
    this.setStatus({ phase: "hlae" });
    const progress = (busy: string) => this.setHlae({ busy });
    try {
      if (needHlae) {
        const rel = this.latestRelease ?? (this.latestRelease = await latestHlae());
        this.log(h.version ? `updating HLAE ${h.version} -> ${rel.version}` : `installing HLAE ${rel.version} in ${h.dir}`);
        await installHlae(h.dir, rel, progress);
      }
      if (!hasFfmpeg(h.dir)) {
        this.log("installing ffmpeg for HLAE");
        await installFfmpeg(h.dir, progress);
      }
      this.setStatus({ hlae: { ...this.localHlae(this.status.hlae), error: null } });
      this.log(`HLAE ${this.status.hlae.version} ready`);
    } catch (e) {
      this.log(`HLAE: ${(e as Error).message}`);
      this.setStatus({ hlae: { ...this.localHlae(this.status.hlae), error: (e as Error).message } });
      // Don't retry a failing automatic install every minute.
      this.nextHlaeCheck = Date.now() + 3_600_000;
    }
  }

  private loadState(): WatchState {
    try {
      const st = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as WatchState;
      if (adoptCarriedOverJobs(st.jobs, BOT_DEMOS)) {
        this.st = st;
        this.saveState();
      }
      return st;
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
    void this.syncHost();
    this.nextCleanup = Date.now() + CLEANUP_DELAY_MS;
    this.setStatus({ hlae: this.localHlae(this.status.hlae) });
    this.poke();
  }

  private nextCleanup = Date.now() + CLEANUP_DELAY_MS;

  /** Starts, restarts or stops Postplant's own match bot to match the settings. */
  private syncHost(): Promise<void> {
    return botHost.sync(hostSettings(this.cfg, demoDirs(this.cfg.watch.folders)));
  }

  /** Queued, being worked on, or open in CS2. */
  private inUse(file: string): boolean {
    return this.tasks.some((t) => t.demo === file) || this.status.demo === file || this.status.viewer?.demo === file;
  }

  /** Deletes a demo from the list (to the Recycle Bin). Its clips stay, and the match bot won't fetch it again. */
  async deleteDemo(file: string): Promise<void> {
    const demo = (await this.listDemos()).find((d) => d.file === path.resolve(file));
    if (!demo) throw new Error("That demo isn't in your demo folders.");
    if (this.inUse(demo.file)) throw new Error("That demo is in use: it's queued, being clipped or open in CS2.");
    await recycle(demo.file);
    // CS2 keeps a small file next to demos it downloaded.
    if (fs.existsSync(`${demo.file}.info`)) await recycle(`${demo.file}.info`).catch(() => {});
    this.log(`deleted ${demo.name}`);
    this.emit("library");
  }

  /** "Delete demos after X days": only what the match bot downloaded, never other demo folders. */
  private deleteOldDemos(): void {
    this.nextCleanup = Date.now() + 60 * 60_000;
    if (!this.cfg.bot.enabled || !this.cfg.bot.deleteOld) return;
    const old = oldDemos(BOT_DEMOS, this.cfg.bot.deleteAfterDays).filter((f) => !this.inUse(path.resolve(f)));
    let gone = 0;
    for (const f of old) {
      try {
        fs.rmSync(f, { force: true });
        gone++;
      } catch (e) {
        this.log(`match bot: couldn't delete ${path.basename(f)}: ${(e as Error).message}`);
      }
    }
    if (gone) {
      this.log(`match bot: deleted ${plural(gone, "demo")} downloaded more than ${plural(this.cfg.bot.deleteAfterDays, "day")} ago`);
      this.emit("library");
    }
  }

  setWatching(on: boolean, backlog = 0): void {
    if (on && !this.st.watching && !Object.keys(this.st.jobs).length) this.st.since = Date.now();
    this.st.watching = on;
    this.saveState();
    this.log(on ? "watching for new demos" : "stopped watching");
    if (on && backlog) void this.queueBacklog(backlog).catch((e) => this.log(`couldn't queue older demos: ${(e as Error).message}`));
    this.setStatus({ watching: on });
    this.poke();
  }

  /** Clips the newest N demos that were skipped as old. */
  private async queueBacklog(n: number): Promise<void> {
    for (const d of (await this.listDemos()).filter((d) => !this.inUse(d.file) && (this.st.jobs[d.file]?.status === "skipped" || !this.st.jobs[d.file])).slice(0, n)) {
      delete this.st.jobs[d.file];
      this.tasks.push({ demo: d.file, clipIds: null });
    }
    this.poke();
  }

  private demoFolders(): string[] {
    const dirs = demoDirs(this.cfg.watch.folders);
    if (botEnabled(this.cfg) && fs.existsSync(BOT_DEMOS) && !dirs.includes(path.resolve(BOT_DEMOS))) dirs.push(path.resolve(BOT_DEMOS));
    return dirs;
  }

  /** The library, with where each clip's demo is now: where it was clipped, or moved to another demo folder (null: gone). */
  libraryWithDemos(): (ClipRecord & { demoFile: string | null })[] {
    const byName = new Map<string, string>();
    for (const dir of this.demoFolders()) for (const name of fs.readdirSync(dir)) if (/\.dem$/i.test(name)) byName.set(name.toLowerCase(), path.join(dir, name));
    const found = new Map<string, string | null>();
    return this.library().map((c) => {
      if (!found.has(c.demo)) found.set(c.demo, fs.existsSync(c.demo) ? c.demo : (byName.get(path.basename(c.demo).toLowerCase()) ?? null));
      return { ...c, demoFile: found.get(c.demo)! };
    });
  }

  async listDemos(): Promise<DemoInfo[]> {
    const out: DemoInfo[] = [];
    const maps: Promise<string>[] = [];
    // By file name, like the Clips page, so they're still found after the demo has moved.
    const clips = new Map<string, number>();
    const key = (file: string) => path.basename(file).toLowerCase();
    for (const c of this.library()) clips.set(key(c.demo), (clips.get(key(c.demo)) ?? 0) + 1);
    for (const dir of this.demoFolders()) {
      for (const name of fs.readdirSync(dir)) {
        if (!/\.dem$/i.test(name)) continue;
        const file = path.join(dir, name);
        try {
          const st = fs.statSync(file);
          out.push({ file, name, folder: dir, size: st.size, mtime: st.mtimeMs, playedAt: demoPlayedAt(file, st.mtimeMs), map: "", fromBot: dir === path.resolve(BOT_DEMOS), clips: clips.get(key(name)) ?? 0, job: this.st.jobs[file] ?? null, queued: this.tasks.some((t) => t.demo === file) });
          maps.push(demoMap(file, st.size, st.mtimeMs));
        } catch {
          // gone between listing and stat
        }
      }
    }
    for (const [i, map] of maps.entries()) out[i]!.map = await map;
    // Newest match first: download dates jump around when older matches are downloaded later.
    return out.sort((a, b) => b.playedAt - a.playedAt || b.mtime - a.mtime);
  }

  /** Every highlight in a demo, marking the ones already recorded. */
  async planDemo(file: string): Promise<{
    map: string;
    linkedSteamId: string;
    tickRate: number;
    padBeforeSec: number;
    padAfterSec: number;
    players: { steamid: string; name: string }[];
    rounds: TimelineRound[];
    clips: (Clip & { recorded: boolean })[];
    recordedIds: string[];
  }> {
    // Every player's highlights: the picker shows the linked account's first and the rest on request.
    const plan = await buildPlan(file, { ...this.cfg, clipOthers: true }, {}, (s) => this.log(s));
    const recorded = new Set(this.library().filter((c) => c.demo === path.resolve(file)).map((c) => c.id));
    const rounds = plan.match.rounds.map((r) => ({
      number: r.number,
      startTick: r.startTick,
      freezeEndTick: r.freezeEndTick,
      endTick: r.endTick,
      lastTick: r.lastTick,
      winner: r.winner,
      teams: r.teams,
      kills: r.kills.map((k) => ({ tick: k.tick, attacker: k.attacker, victim: k.victim, weapon: k.weapon, headshot: k.headshot })),
    }));
    return {
      map: plan.map,
      linkedSteamId: this.cfg.linkedSteamId,
      tickRate: plan.tickRate,
      padBeforeSec: this.cfg.padBeforeSec,
      padAfterSec: this.cfg.padAfterSec,
      players: plan.match.players,
      rounds,
      clips: plan.clips.map((c) => ({ ...c, recorded: recorded.has(c.id) })),
      recordedIds: [...recorded],
    };
  }

  /** The clips a hand-picked run records: highlights by id, plus timeline edits. Throws on a bad edit. */
  private async pickedClips(demo: string, clipIds: string[], edits: ClipEdit[], record?: JobRecordOptions): Promise<{ plan: BuiltPlan; clips: Clip[] }> {
    // Every player's highlights, as the picker showed them (with this job's music play-out).
    const plan = await buildPlan(demo, { ...this.cfg, clipOthers: true, record: withJobRecord(this.cfg.record, record) }, {}, (s) => this.log(s));
    const byId = new Map(plan.clips.map((c) => [c.id, c]));
    const clips = clipIds.map((id) => byId.get(id)).filter((c): c is Clip => !!c);
    for (const e of edits) clips.push(editedClip(plan.match, this.cfg, e, e.base ? byId.get(e.base) : undefined));
    const seen = new Set<string>();
    return { plan, clips: clips.filter((c) => !seen.has(c.id) && seen.add(c.id)).sort((a, b) => a.parts[0]!.startTick - b.parts[0]!.startTick) };
  }

  /** Throws if any edit doesn't fit the demo, before it's queued. */
  async checkEdits(demo: string, edits: ClipEdit[]): Promise<void> {
    if (edits.length) await this.pickedClips(demo, [], edits);
  }

  enqueue(demo: string, clipIds: string[] | null, edits: ClipEdit[] = [], record?: JobRecordOptions): void {
    const job = record && Object.keys(record).length ? record : undefined;
    this.tasks.push({ demo, clipIds: clipIds || edits.length ? (clipIds ?? []) : null, edits, record: job });
    const n = (clipIds?.length ?? 0) + edits.length;
    this.log(`queued ${path.basename(demo)} (${clipIds || edits.length ? plural(n, "clip") : "automatic"}${job ? `, own recording settings: ${Object.keys(job).join(", ")}` : ""})`);
    this.setStatus({});
    this.poke();
  }

  private readonly viewer = new Cs2Viewer(
    (s) => this.log(s),
    () => {
      this.setStatus({ viewer: this.viewer.status });
      if (!this.viewer.status) this.poke();
    },
  );

  /** Plays a demo in CS2 at a tick (default: the first round), following a player when they're in it. */
  async openInCs2(file: string, tick?: number, steamid?: string): Promise<{ player: string | null }> {
    const free = () => {
      if (this.busy) throw new Error("Postplant is recording with CS2 right now; wait until it's done.");
    };
    free();
    const demo = path.resolve(file);
    const target = viewTarget((await buildPlan(demo, this.cfg, {}, (s) => this.log(s))).match, tick, steamid);
    // A recording may have started while the demo was read.
    free();
    // Its own port, so a recording never mistakes this CS2 (without HLAE) for one it can use.
    await this.viewer.open(demo, target, this.cfg.record.netconPort + 1);
    return { player: target.player };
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
  private async scan(): Promise<void> {
    for (const d of await this.listDemos()) {
      const j = this.st.jobs[d.file];
      if (j && (j.status !== "failed" || j.attempts >= MAX_ATTEMPTS)) continue;
      if (Date.now() - d.mtime < SETTLE_MS || this.inUse(d.file)) continue;
      if (!j && d.mtime < this.st.since) {
        this.st.jobs[d.file] = { status: "skipped", at: Date.now(), attempts: 0 };
        continue;
      }
      this.tasks.push({ demo: d.file, clipIds: null });
    }
    this.saveState();
  }

  /** Fetches matches the bot downloaded since watching began. */
  private fetchingOlder = false;

  /**
   * Downloads the newest `count` bot matches not fetched yet, whenever they were played. They show
   * up under Demos to clip by hand (they're older than Watch, so the watcher leaves them).
   */
  async fetchOlderBotDemos(count: number): Promise<number> {
    if (!botEnabled(this.cfg)) throw new Error("Turn on the match bot and save first.");
    if (this.fetchingOlder) throw new Error("Already fetching matches from the bot.");
    this.fetchingOlder = true;
    try {
      const fetched = new Set(this.st.botFetched ?? []);
      const got = await fetchNewBotDemos(this.cfg, 0, fetched, (s) => this.log(s), count);
      if (got.length) {
        this.st.botFetched = [...fetched, ...got];
        this.saveState();
      }
      this.log(got.length ? `match bot: ${got.length} older match${got.length === 1 ? "" : "es"} fetched; clip them under Demos` : "match bot: no older matches left to fetch");
      this.emit("library");
      return got.length;
    } finally {
      this.fetchingOlder = false;
    }
  }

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
    if (!fs.existsSync(t.demo)) {
      // Usually a fetched demo that an earlier run in the queue already clipped and deleted.
      this.log(`${path.basename(t.demo)}: skipped, the demo isn't there anymore${prev?.status === "done" ? " (already clipped)" : ""}`);
      return;
    }
    this.setStatus({ phase: "planning", demo: t.demo, clip: null, error: null });
    try {
      let plan;
      if (t.clipIds) {
        const picked = await this.pickedClips(t.demo, t.clipIds, t.edits ?? [], t.record);
        plan = picked.plan;
        plan.clips = picked.clips;
      } else plan = await buildPlan(t.demo, this.cfg, { max: this.cfg.watch.maxClipsPerMatch }, (s) => this.log(s));
      this.log(`${path.basename(t.demo)}: ${plan.map}, ${plan.clips.length} clips`);
      const job: Job = { status: "no-clips", at: Date.now(), attempts: 0, map: plan.map };
      if (plan.clips.length) {
        this.setStatus({ phase: "recording" });
        job.clips = await recordPlan(plan, withJobRecord(this.cfg.record, t.record), (s) => this.log(`  ${s}`), {
          onClip: (index, count, clip) => this.setStatus({ clip: { index, count, title: clip.title } }),
          shouldStop: () => this.stopRequested,
        });
        job.status = "done";
      }
      if (t.clipIds && prev?.clips?.length) job.clips = [...new Set([...prev.clips, ...(job.clips ?? [])])];
      if (t.clipIds && job.status === "no-clips" && prev) job.status = prev.status === "failed" ? "no-clips" : prev.status;
      this.st.jobs[t.demo] = job;
      // The bot keeps its own copy of the demo.
      // Keep it while another run for the same demo is still queued.
      const again = this.tasks.some((o) => o.demo === t.demo);
      if (this.cfg.bot.deleteDemos && !again && path.dirname(path.resolve(t.demo)) === path.resolve(BOT_DEMOS) && !this.stopRequested) {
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
    try {
      if (await encryptSavedKeys()) this.log("encrypted the saved match bot key in the settings");
    } catch (e) {
      this.log(`the saved match bot key is still plain text in the settings: ${(e as Error).message}`);
    }
    for (const what of unreadableKeys()) this.log(`the saved ${what} couldn't be decrypted (was it saved on another PC or Windows account?): enter it again in Settings, Match bot`);
    await this.syncHost();
    let nextCheck = 0;
    for (;;) {
      if (!this.busy && Date.now() >= this.nextAppCheck) await this.checkApp();
      if (!this.busy && !this.updatingApp) await this.maintainHlae();
      if (Date.now() >= this.nextCleanup) this.deleteOldDemos();
      if (this.st.watching && Date.now() >= nextCheck) {
        this.setStatus({ phase: "checking" });
        if (botEnabled(this.cfg)) await this.syncBot();
        try {
          await this.scan();
        } catch (e) {
          this.log(`check failed: ${(e as Error).message}`);
        }
        nextCheck = Date.now() + this.cfg.watch.pollMinutes * 60_000;
        this.setStatus({ lastCheck: Date.now() });
      }
      while (this.tasks.length && !this.updatingApp) {
        // Never take over CS2 while someone is playing.
        if (this.viewer.active || cs2Running()) {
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
        const ms = Math.min(
          this.tasks.length ? 15_000 : this.st.watching ? Math.max(1000, nextCheck - Date.now()) : 3_600_000,
          Math.max(1000, this.nextHlaeCheck - Date.now()),
          Math.max(1000, this.nextAppCheck - Date.now()),
          Math.max(1000, this.nextCleanup - Date.now()),
          this.hlaeAsked ? 15_000 : Infinity,
        );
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

