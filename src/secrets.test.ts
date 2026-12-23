import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { defaultSettings, encryptSavedKeys, readSettings, writeSettings } from "./config.ts";
import { MASK, mask, unmask } from "./secrets.ts";

const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "postplant-keys-")), "config.json");
const stored = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")).bot;

test("keys are encrypted in the file, read back, and left alone when unchanged", async () => {
  const file = tempFile();
  const cfg = defaultSettings();
  cfg.bot.apiKey = "SECRET-KEY-é";
  await writeSettings(cfg, file);
  expect(fs.readFileSync(file, "utf8")).not.toContain("SECRET");
  const first = stored(file);
  expect(first.apiKey).toMatch(/^dpapi:/);
  expect(first.token).toBe("");
  expect(readSettings(file).bot.apiKey).toBe("SECRET-KEY-é");
  await writeSettings(readSettings(file), file);
  expect(stored(file).apiKey).toBe(first.apiKey);
  cfg.bot.apiKey = "";
  await writeSettings(cfg, file);
  expect(stored(file).apiKey).toBe("");
});

test("settings from before are converted, with everything else kept", async () => {
  const file = tempFile();
  fs.writeFileSync(file, JSON.stringify({ closeToTray: false, later: 1, bot: { url: "http://bot:8730", token: "old-token" } }));
  expect(await encryptSavedKeys(file)).toBe(true);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  expect(raw).toMatchObject({ closeToTray: false, later: 1, bot: { url: "http://bot:8730" } });
  expect(raw.bot.token).toMatch(/^dpapi:/);
  expect(readSettings(file).bot).toMatchObject({ mode: "remote", token: "old-token" });
  expect(await encryptSavedKeys(file)).toBe(false);
});

test("a key from another PC reads as empty and isn't wiped by saving something else", async () => {
  const file = tempFile();
  const foreign = `dpapi:${Buffer.from("not for this account").toString("base64")}`;
  fs.writeFileSync(file, JSON.stringify({ bot: { mode: "remote", url: "http://bot:8730", token: foreign } }));
  const cfg = readSettings(file);
  expect(cfg.bot.token).toBe("");
  await writeSettings(cfg, file);
  expect(stored(file).token).toBe(foreign);
  cfg.bot.token = "new";
  await writeSettings(cfg, file);
  expect(readSettings(file).bot.token).toBe("new");
});

test("the settings page gets dots, and sending them back keeps the key", () => {
  expect([mask("key"), mask("")]).toEqual([MASK, ""]);
  expect(unmask(MASK, "key")).toBe("key");
  expect(unmask("•••", "key")).toBe("key");
  expect(unmask(`${MASK}pasted `, "key")).toBe("pasted");
  expect(unmask("", "key")).toBe("");
});
