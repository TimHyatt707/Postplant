import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { clipFile, clipSettings } from "./clip-file.ts";
import { checkJobRecord, defaultSettings, type RecordOptions } from "./config.ts";

const rec = defaultSettings().record;
const src = { width: 1280, height: 960 };
const parts = [{ startTick: 100, endTick: 500 }];
const key = (over: Partial<RecordOptions> = {}, stretch: typeof src | null = null, p = parts, music = true) => clipSettings({ ...rec, ...over }, src, stretch, p, music);

test("the fingerprint changes with what's seen or heard, not with settings that do nothing", () => {
  const base = key();
  expect(key()).toBe(base);
  const other = [
    key({ codec: "av1" }),
    key({ fps: 120 }),
    key({ crf: 18 }),
    key({ trueView: true }),
    key({ hud: { ...rec.hud, radar: false } }),
    key({ viewmodel: { ...rec.viewmodel, custom: true } }),
    key({}, { width: 2560, height: 1440 }),
    key({}, null, [{ startTick: 100, endTick: 600 }]),
    key({}, null, parts, false),
  ];
  expect(new Set([base, ...other]).size).toBe(other.length + 1);
  // Quality is set by CRF here, the viewmodel isn't custom, and where or how CS2 runs isn't seen.
  expect(key({ videoKbps: 9000, maxClipMB: 8, viewmodel: { ...rec.viewmodel, fov: 68 }, hideGame: true, outDir: "x" })).toBe(base);
});

test("other settings save next to the old clip; the same settings, or asking for it, replace it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "postplant-clip-"));
  const known: { file: string; id: string; settings?: string }[] = [];
  const save = (settings: string, replace = false, id = "c1", written: string[] = []) => {
    const file = clipFile(dir, "R3 player 3k", { id, settings }, known, replace, written);
    fs.writeFileSync(file, "x");
    const name = path.basename(file);
    known.splice(0, known.length, ...known.filter((k) => k.file !== name), { file: name, id, settings });
    return name;
  };
  expect(save("a")).toBe("R3 player 3k.mp4");
  expect(save("a")).toBe("R3 player 3k.mp4");
  expect(save("b")).toBe("R3 player 3k (2).mp4");
  expect(save("b", true)).toBe("R3 player 3k (2).mp4");
  expect(save("c", true)).toBe("R3 player 3k.mp4");
  // Another moment with the same name, in the same run.
  expect(save("c", true, "c2", [path.join(dir, "R3 player 3k.mp4"), path.join(dir, "R3 player 3k (2).mp4")])).toBe("R3 player 3k (3).mp4");
});

test("clips from before settings were kept, and files that aren't ours, stay", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "postplant-clip-"));
  fs.writeFileSync(path.join(dir, "old.mp4"), "x");
  const old = [{ file: "old.mp4", id: "c1" }];
  const name = (known: typeof old, replace: boolean) => path.basename(clipFile(dir, "old", { id: "c1", settings: "a" }, known, replace));
  expect(name(old, false)).toBe("old (2).mp4");
  expect(name(old, true)).toBe("old.mp4");
  expect(name([], true)).toBe("old (2).mp4");
});

test("off unless chosen, for everything or one recording", () => {
  expect(rec.replaceClips).toBe(false);
  expect(checkJobRecord({ replaceClips: true })).toEqual({ replaceClips: true });
});
