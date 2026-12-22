import { expect, test } from "vitest";
import { checkJobRecord, defaultSettings } from "./config.ts";
import { videoArgs } from "./encode.ts";
import { stretchSize } from "./stretch.ts";

const s = (width: number, height: number) => ({ width, height });
const monitor = s(2560, 1440);

test("stretches to the monitor's size or a shape, without losing detail", () => {
  expect(stretchSize(s(1280, 960), "off", monitor)).toBeNull();
  expect(stretchSize(s(1280, 960), "monitor", monitor)).toEqual(monitor);
  expect(stretchSize(s(1440, 1080), "16:9", monitor)).toEqual(s(1920, 1080));
  expect(stretchSize(s(1280, 960), "16:9", monitor)).toEqual(s(1706, 960));
  expect(stretchSize(s(1440, 1080), "16:10", monitor)).toEqual(s(1728, 1080));
  expect(stretchSize(s(1920, 1440), "21:9", monitor)).toEqual(s(3440, 1440));
  // Wider than asked for: grows taller instead of narrower.
  expect(stretchSize(s(1920, 1080), "16:10", monitor)).toEqual(s(1920, 1200));
});

test("leaves clips that already fit alone, and falls back to 16:9 without a monitor size", () => {
  expect(stretchSize(monitor, "monitor", monitor)).toBeNull();
  expect(stretchSize(s(1920, 1080), "16:9", monitor)).toBeNull();
  expect(stretchSize(s(1366, 768), "16:9", monitor)).toBeNull();
  expect(stretchSize(s(1440, 1080), "monitor", null)).toEqual(s(1920, 1080));
});

const rec = { ...defaultSettings().record };

test("the stretch goes into ffmpeg's options, unless custom ones have their own filter", () => {
  expect(rec.stretch).toBe("off");
  expect(videoArgs(rec)).not.toContain("-vf");
  const vf = "-vf scale=1920:1080:flags=lanczos,setsar=1";
  expect(videoArgs(rec, s(1920, 1080))).toContain(vf);
  expect(videoArgs({ ...rec, customArgs: "-c:v libx264 -crf 10" }, s(1920, 1080))).toBe(`-c:v libx264 -crf 10 ${vf}`);
  for (const customArgs of ["-vf hflip -c:v libx264", "-c:v libx264 -filter:v hflip"]) expect(videoArgs({ ...rec, customArgs }, s(1920, 1080))).toBe(customArgs);
});

test("AV1 uses its own quality scale, and no peak bitrate on the CPU (SVT-AV1 refuses it)", () => {
  const av1 = { ...rec, codec: "av1" as const };
  expect(videoArgs(av1)).toBe("-c:v libsvtav1 -pix_fmt yuv420p -preset 8 -crf 31");
  expect(videoArgs({ ...av1, encoder: "nvenc" })).toContain("-c:v av1_nvenc -pix_fmt yuv420p -preset p5 -rc vbr -cq 31 -b:v 0");
  expect(videoArgs({ ...av1, rateMode: "bitrate", videoKbps: 9000 })).toBe("-c:v libsvtav1 -pix_fmt yuv420p -preset 8 -b:v 9000k");
  expect(videoArgs({ ...av1, encoder: "nvenc", rateMode: "bitrate", videoKbps: 9000 })).toContain("-maxrate 13500k");
});

test("one recording may use AV1 and its own stretch", () => {
  expect(checkJobRecord({ codec: "av1", stretch: "monitor" })).toEqual({ codec: "av1", stretch: "monitor" });
  expect(() => checkJobRecord({ stretch: "5:4" })).toThrow("stretch");
});
