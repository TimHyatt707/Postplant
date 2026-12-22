// "Open in CS2": plays a demo in the real game, at a moment and from a player's view.
//
// CS2 is started through Steam with -insecure and its console port, without HLAE. -insecure is what
// opens the port, and it keeps that session off VAC-secured servers. On top of that the game is
// closed as soon as the demo is left, so a session Postplant talks to is never used to join a match.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cs2InFront, focusCs2, showApp } from "./app-window.ts";
import { CS2_DIR, STEAM } from "./config.ts";
import { NetCon, sleep } from "./netcon.ts";
import type { Match } from "./parse.ts";
import { cs2Running, csgoDir, quote, restorePendingVideoConfigs, run, waitForGame } from "./record.ts";

export interface ViewTarget {
  tick: number;
  /** What `spec_player` takes to follow the player (slot + 1); 0 when there's no one to follow. */
  spec: number;
  player: string | null;
}

/** Where to start and who to follow: the round at `tick` (else the first one), and the player's slot in it. */
export function viewTarget(match: Pick<Match, "rounds" | "players" | "tickRate">, tick?: number, steamid?: string): ViewTarget {
  const first = match.rounds[0];
  const at = tick ?? (first ? Math.max(first.startTick, first.freezeEndTick - 3 * match.tickRate) : 0);
  const round = match.rounds.findLast((r) => r.startTick <= at) ?? first;
  const who = steamid ? match.players.find((p) => p.steamid === steamid) : undefined;
  const slot = who ? round?.slots[who.steamid] : undefined;
  return { tick: Math.max(0, Math.round(at)), spec: slot === undefined ? 0 : slot + 1, player: slot === undefined ? null : who!.name };
}

/** What `demo_info` prints when no demo is loaded. */
export const DEMO_LEFT = /not currently playing back a demo/i;

export interface ViewerStatus {
  demo: string;
  state: "starting" | "loading" | "open" | "closing";
}

export class Cs2Viewer {
  status: ViewerStatus | null = null;
  private con: NetCon | null = null;
  private playing: string | null = null;
  private opening = false;
  private readonly log: (s: string) => void;
  private readonly changed: () => void;

  constructor(log: (s: string) => void, changed: () => void) {
    this.log = log;
    this.changed = changed;
  }

  /** CS2 is open for viewing, or about to be: nothing may record meanwhile. */
  get active(): boolean {
    return this.opening || !!this.con;
  }

  private set(status: ViewerStatus | null): void {
    this.status = status;
    this.changed();
  }

  /** Resolves once the demo plays at the target. A CS2 this opened earlier is reused. */
  async open(demo: string, target: ViewTarget, port: number): Promise<void> {
    if (this.opening || this.status?.state === "closing") throw new Error("CS2 is still opening or closing; try again in a moment.");
    if (!this.con && cs2Running()) throw new Error("CS2 is already open. Close it first: Postplant starts it in a separate, offline mode for demos.");
    this.opening = true;
    try {
      if (!this.con) {
        this.set({ demo, state: "starting" });
        restorePendingVideoConfigs(this.log);
        clearLinks();
        this.log(`opening ${path.basename(demo)} in CS2`);
        spawn(path.join(STEAM, "steam.exe"), ["-applaunch", "730", "-insecure", "-netconport", String(port), "-novid"], { detached: true, stdio: "ignore" }).unref();
        const con = new NetCon(port);
        try {
          await waitForGame(con, this.log);
        } catch (e) {
          con.close();
          throw new Error(`CS2 didn't start for the demo: ${(e as Error).message}`);
        }
        this.con = con;
        void this.watch(con);
      }
      const con = this.con;
      if (this.playing !== demo) {
        this.set({ demo, state: "loading" });
        const rel = await intoGame(demo);
        this.playing = demo;
        const loaded = con.waitFor(/Demo Skipping finished|received full update/i, 180_000);
        con.send(`playdemo ${quote(rel.replace(/\.dem$/i, ""))}`);
        await loaded;
        await sleep(3000);
      }
      await run(con, `demo_gototick ${target.tick}`, 60_000);
      await run(con, "demo_resume");
      if (target.spec > 0) {
        await sleep(1500);
        await run(con, `spec_player ${target.spec}`);
      }
      this.set({ demo, state: "open" });
      // CS2 can start behind other windows.
      await focusCs2();
      this.log(`CS2 is showing ${path.basename(demo)}${target.player ? `, following ${target.player}` : ""}; it closes when you leave the demo`);
    } catch (e) {
      // Never leave a half-opened session running.
      if (this.con) void this.quit(this.con);
      else this.set(null);
      throw e;
    } finally {
      this.opening = false;
    }
  }

  /** Closes CS2 once the demo is left (twice in a row, so a seek or load can't trip it). */
  private async watch(con: NetCon): Promise<void> {
    let left = 0;
    for (;;) {
      await sleep(1000);
      if (this.con !== con) return;
      if (!con.connected) break;
      if (this.opening) {
        left = 0;
        continue;
      }
      const out = await con.query("demo_info", 500).catch(() => null);
      if (!out) break;
      left = out.some((l) => DEMO_LEFT.test(l)) ? left + 1 : 0;
      if (left >= 2 && !this.opening) {
        this.log("demo closed: closing CS2 too, so this session can't join a match");
        break;
      }
    }
    await this.quit(con);
  }

  private async quit(con: NetCon): Promise<void> {
    if (this.con !== con) return;
    this.set({ demo: this.playing ?? "", state: "closing" });
    // Back to Postplant afterwards, unless the user has already moved on to another window.
    const back = !con.connected || !cs2Running() || (await cs2InFront());
    try {
      if (con.connected) con.send("quit");
    } catch {
      // already gone
    }
    for (let i = 0; i < 10 && cs2Running(); i++) await sleep(1000);
    if (cs2Running()) {
      try {
        execFileSync("taskkill", ["/F", "/IM", "cs2.exe"], { stdio: "ignore", windowsHide: true });
      } catch {
        // it closed in the meantime
      }
      await sleep(1000);
    }
    con.close();
    this.con = null;
    this.playing = null;
    clearLinks();
    this.set(null);
    if (back) showApp();
  }
}

const linkDir = () => path.join(csgoDir(path.join(CS2_DIR, "game/bin/win64/cs2.exe")), "replays", "postplant");

/** CS2 only plays demos inside its own folder: links the demo in (or copies it from another drive). */
async function intoGame(demo: string): Promise<string> {
  const csgo = csgoDir(path.join(CS2_DIR, "game/bin/win64/cs2.exe"));
  const rel = path.relative(csgo, demo);
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) return rel;
  const file = path.join(linkDir(), path.basename(demo));
  fs.mkdirSync(linkDir(), { recursive: true });
  if (!fs.existsSync(file)) {
    try {
      fs.linkSync(demo, file);
    } catch {
      await fs.promises.copyFile(demo, file);
    }
  }
  return path.relative(csgo, file);
}

function clearLinks(): void {
  try {
    fs.rmSync(linkDir(), { recursive: true, force: true });
  } catch {
    // CS2 still holds one: cleared next time
  }
}
