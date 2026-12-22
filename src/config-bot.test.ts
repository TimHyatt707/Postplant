import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { readSettings } from "./config.ts";

const settingsFile = (bot: unknown) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "postplant-cfg-")), "config.json");
  fs.writeFileSync(file, JSON.stringify({ bot }));
  return file;
};

test("a bot set up before Postplant could run one stays a bot to connect to", () => {
  const bot = readSettings(settingsFile({ enabled: true, url: "http://192.168.1.20:8730", token: "t", deleteDemos: false })).bot;
  expect(bot).toMatchObject({ enabled: true, mode: "remote", url: "http://192.168.1.20:8730", apiKey: "", pollMinutes: 10 });
});

test("old demos are kept unless asked, and a bad number of days falls back to 30", () => {
  expect(readSettings(settingsFile(undefined)).bot).toMatchObject({ deleteOld: false, deleteAfterDays: 30 });
  for (const bad of [0, -5, null, "7"]) expect(readSettings(settingsFile({ deleteOld: true, deleteAfterDays: bad })).bot.deleteAfterDays).toBe(30);
});

test("new settings run the bot in Postplant; a bad mode falls back to that", () => {
  expect(readSettings(settingsFile(undefined)).bot.mode).toBe("hosted");
  expect(readSettings(settingsFile({ mode: "docker" })).bot.mode).toBe("hosted");
  expect(readSettings(settingsFile({ mode: "remote" })).bot.mode).toBe("remote");
});
