import path from "node:path";
import { describe, expect, it } from "vitest";
import { adoptCarriedOverJobs } from "./carry-over.ts";

const NEW = path.join("C:\\Users\\me\\AppData\\Roaming\\com.cs2tools.postplant", "bot-demos");

describe("adoptCarriedOverJobs", () => {
  it("points jobs for Democlip's and Autoclip's bot demos at Postplant's copies", () => {
    const jobs: Record<string, string> = {
      "C:\\Users\\me\\AppData\\Roaming\\com.cs2tools.democlip\\bot-demos\\a.dem": "done",
      "C:\\Users\\me\\AppData\\Roaming\\com.cs2tools.autoclip\\bot-demos\\b.dem": "no-clips",
    };
    expect(adoptCarriedOverJobs(jobs, NEW)).toBe(true);
    expect(jobs).toEqual({ [path.join(NEW, "a.dem")]: "done", [path.join(NEW, "b.dem")]: "no-clips" });
  });

  it("leaves demos in other folders alone", () => {
    const jobs = {
      "D:\\Steam\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\replays\\m.dem": "done",
      "D:\\Demos\\bot-demos\\c.dem": "done",
      [path.join(NEW, "d.dem")]: "done",
    };
    const before = { ...jobs };
    expect(adoptCarriedOverJobs(jobs, NEW)).toBe(false);
    expect(jobs).toEqual(before);
  });

  it("keeps a job Postplant already has for the same demo", () => {
    const jobs: Record<string, string> = {
      "C:\\Users\\me\\AppData\\Roaming\\com.cs2tools.democlip\\bot-demos\\a.dem": "done",
      [path.join(NEW, "a.dem")]: "failed",
    };
    expect(adoptCarriedOverJobs(jobs, NEW)).toBe(true);
    expect(jobs).toEqual({ [path.join(NEW, "a.dem")]: "failed" });
  });
});
