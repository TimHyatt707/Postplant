// Postplant's first start copies Democlip's (or Autoclip's) data folder, bot-demos included, but the
// watcher's job list still names those demos by their old path. Point those jobs at the copies, or
// the watcher sees every carried-over match bot demo as new and records it again.
import path from "node:path";

const OLD_APP_IDS = ["com.cs2tools.democlip", "com.cs2tools.autoclip"];

/** Moves jobs for demos in an older app's bot-demos folder to `botDemos`. Returns true if any moved. */
export function adoptCarriedOverJobs<T>(jobs: Record<string, T>, botDemos: string): boolean {
  let moved = false;
  for (const file of Object.keys(jobs)) {
    const dir = path.win32.dirname(file);
    if (path.win32.basename(dir).toLowerCase() !== "bot-demos") continue;
    if (!OLD_APP_IDS.includes(path.win32.basename(path.win32.dirname(dir)).toLowerCase())) continue;
    const target = path.join(botDemos, path.win32.basename(file));
    if (!(target in jobs)) jobs[target] = jobs[file];
    delete jobs[file];
    moved = true;
  }
  return moved;
}
