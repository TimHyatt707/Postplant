import { describe, expect, it } from "vitest";
import { windowedVideoConfig } from "./video-config.ts";

const cfg = [
  '"video.cfg"',
  "{",
  '\t"setting.defaultres"\t\t"2560"',
  '\t"setting.defaultresheight"\t\t"1440"',
  '\t"setting.fullscreen"\t\t"1"',
  '\t"setting.nowindowborder"\t\t"0"',
  '\t"setting.coop_fullscreen"\t\t"1"',
  '\t"setting.monitor_index"\t\t"0"',
  "}",
  "",
].join("\r\n");

describe("windowedVideoConfig", () => {
  it("switches to a borderless window of the recording size and leaves the rest alone", () => {
    const out = windowedVideoConfig(cfg, 1920, 1080);
    expect(out).toContain('"setting.defaultres"\t\t"1920"');
    expect(out).toContain('"setting.defaultresheight"\t\t"1080"');
    expect(out).toContain('"setting.fullscreen"\t\t"0"');
    expect(out).toContain('"setting.nowindowborder"\t\t"1"');
    expect(out).toContain('"setting.coop_fullscreen"\t\t"0"');
    expect(out).toContain('"setting.monitor_index"\t\t"0"');
    expect(out.split("\r\n")).toHaveLength(cfg.split("\r\n").length);
  });

  it("adds settings the file doesn't have", () => {
    const out = windowedVideoConfig('"video.cfg"\n{\n\t"setting.monitor_index"\t\t"0"\n}\n', 1280, 720);
    expect(out).toBe(
      '"video.cfg"\n{\n\t"setting.monitor_index"\t\t"0"\n\t"setting.fullscreen"\t\t"0"\n\t"setting.nowindowborder"\t\t"1"\n\t"setting.defaultres"\t\t"1280"\n\t"setting.defaultresheight"\t\t"720"\n}\n',
    );
  });
});
