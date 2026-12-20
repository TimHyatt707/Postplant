// Clips every new demo that shows up in the watched folders (and their `replays` subfolders).
import fs from "node:fs";
import path from "node:path";
import { ROOT, type Config } from "./config.ts";
import { buildPlan } from "./plan.ts";
import { cs2Running, recordPlan } from "./record.ts";
import { sleep } from "./netcon.ts";

type JobStatus = "done" | "no-clips" | "failed" | "skipped";

interface Job {
  status: JobStatus;
  at: number;
  attempts: number;
  map?: string;
  clips?: string[];
  error?: string;
}

interface WatchState {
  /** When the watcher first ran: demos from before then are not clipped unless asked (--backlog). */
  since: number;
  /** Keyed by the demo's full path. */
  jobs: Record<string, Job>;
}

const STATE_FILE = path.join(ROOT, "watch-state.json");
const MAX_ATTEMPTS = 3;
/** A demo changed this recently may still be downloading or copying. */
const SETTLE_MS = 60_000;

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

/** Each folder and its `replays` subfolder, like the 2D viewer watches them. */
export function demoDirs(folders: string[]): string[] {
  const dirs = new Set<string>();
  for (const f of folders) {
    for (const d of [f, path.join(f, "replays")]) if (fs.existsSync(d) && fs.statSync(d).isDirectory()) dirs.add(path.resolve(d));
  }
  return [...dirs];
}

interface Demo {
  file: string;
  mtime: number;
}

function listDemos(folders: string[]): Demo[] {
  const out: Demo[] = [];
  for (const dir of demoDirs(folders)) {
    for (const name of fs.readdirSync(dir)) {
      if (!/\.dem$/i.test(name)) continue;
      const file = path.join(dir, name);
      try {
        out.push({ file, mtime: fs.statSync(file).mtimeMs });
      } catch {
        // gone between listing and stat
      }
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

async function clipDemo(cfg: Config, demo: Demo): Promise<Job> {
  const plan = buildPlan(demo.file, cfg, { max: cfg.watch.maxClipsPerMatch }, log);
  log(`${path.basename(demo.file)}: ${plan.map}, ${plan.clips.length} clips`);
  const job: Job = { status: "no-clips", at: Date.now(), attempts: 0, map: plan.map };
  if (plan.clips.length) {
    job.clips = await recordPlan(plan, cfg.record, (s) => log(`  ${s}`));
    job.status = "done";
  }
  return job;
}

export async function watch(cfg: Config, opts: { once?: boolean; backlog?: number } = {}): Promise<void> {
  const dirs = demoDirs(cfg.watch.folders);
  if (!dirs.length) throw new Error(`none of the watched folders exist: ${cfg.watch.folders.join(", ")}`);
  const st = loadState();
  saveState(st);
  log(`watching ${dirs.join(", ")}`);
  log(`clips go to ${cfg.record.outDir}`);
  let backlog = opts.backlog ?? 0;
  let waitingForCs2 = false;
  for (;;) {
    try {
      const todo: Demo[] = [];
      for (const d of listDemos(cfg.watch.folders)) {
        const j = st.jobs[d.file];
        if (j && (j.status !== "failed" || j.attempts >= MAX_ATTEMPTS)) continue;
        if (Date.now() - d.mtime < SETTLE_MS) continue;
        if (!j && d.mtime < st.since) {
          // Older than the watcher: only the newest --backlog of them.
          if (backlog > 0) {
            backlog--;
            todo.push(d);
          } else st.jobs[d.file] = { status: "skipped", at: Date.now(), attempts: 0 };
          continue;
        }
        todo.push(d);
      }
      saveState(st);
      for (const d of todo) {
        // Never take over CS2 while someone is playing.
        if (cs2Running()) {
          if (!waitingForCs2) log("CS2 is open: waiting until it closes");
          waitingForCs2 = true;
          break;
        }
        waitingForCs2 = false;
        const prev = st.jobs[d.file];
        try {
          st.jobs[d.file] = await clipDemo(cfg, d);
        } catch (e) {
          const attempts = (prev?.attempts ?? 0) + 1;
          st.jobs[d.file] = { status: "failed", at: Date.now(), attempts, error: (e as Error).message };
          log(`${path.basename(d.file)}: failed (${attempts}/${MAX_ATTEMPTS}): ${(e as Error).message}`);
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
