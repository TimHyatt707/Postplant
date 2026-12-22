// Where a recorded clip is saved. Recording a clip again with the same settings replaces it; with
// other settings it's saved next to the old one ("R3 player 3k (2).mp4"), unless asked to replace.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RecordOptions } from "./config.ts";
import type { Size } from "./stretch.ts";

/** A short fingerprint of everything that changes how a clip looks, sounds or is encoded. */
export function clipSettings(o: RecordOptions, source: Size, stretch: Size | null, parts: { startTick: number; endTick: number }[], music: boolean): string {
  // Settings that do nothing with the others as they are don't count.
  const rate = o.rateMode === "bitrate" ? o.videoKbps : o.rateMode === "size" ? o.maxClipMB : o.crf;
  const h = o.hud;
  const look = {
    source: [source.width, source.height],
    stretch: stretch && [stretch.width, stretch.height],
    fps: o.fps,
    video: o.customArgs.trim() || [o.codec, o.encoder, o.rateMode, rate],
    audioKbps: o.audioKbps || 192,
    music,
    trueView: o.trueView,
    hud: Object.entries({
      ...h,
      killfeedStays: h.killfeed && h.killfeedStays,
      killfeedOnlyPlayer: h.killfeed && h.killfeedOnlyPlayer,
      grenadeCrosshair: h.crosshair && h.grenadeCrosshair,
    }).sort(([a], [b]) => (a < b ? -1 : 1)),
    viewmodel: o.viewmodel.custom && [o.viewmodel.fov, o.viewmodel.x, o.viewmodel.y, o.viewmodel.z, o.viewmodel.hand],
    parts: parts.map((p) => [p.startTick, p.endTick]),
  };
  return createHash("sha256").update(JSON.stringify(look)).digest("hex").slice(0, 16);
}

/**
 * The file to save a clip to. `known` is the folder's clips.json; clips from before settings were
 * kept there count as different. Files of this run (`written`) and files that aren't in clips.json
 * are never replaced, except by the same clip with the same settings.
 */
export function clipFile(dir: string, name: string, clip: { id: string; settings: string }, known: { file: string; id: string; settings?: string }[], replace: boolean, written: string[] = []): string {
  const at = (n: number) => (n === 1 ? `${name}.mp4` : `${name} (${n}).mp4`);
  const taken: string[] = [];
  let free = "";
  for (let n = 1; !free; n++) {
    if (fs.existsSync(path.join(dir, at(n)))) taken.push(at(n));
    else free = at(n);
  }
  const rec = (file: string) => known.find((r) => r.file === file);
  const same = taken.find((f) => rec(f)?.id === clip.id && rec(f)?.settings === clip.settings);
  const old = replace ? taken.find((f) => rec(f) && !written.includes(path.join(dir, f))) : undefined;
  return path.join(dir, same ?? old ?? free);
}
