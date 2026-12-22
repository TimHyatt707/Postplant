import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { BotHost } from "./bot-host.ts";

// A stand-in bot: answers /api/status with the settings it was started with, quits when stdin closes.
const FAKE_BOT = `
import http from "node:http";
const env = process.env;
http.createServer((req, res) => {
  const ok = req.headers.authorization === "Bearer " + env.BOT_TOKEN;
  res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
  res.end(JSON.stringify({ demos: env.DEMOS_DIR, others: env.OTHER_DEMO_DIRS, poll: env.POLL_MINUTES, host: env.LISTEN_HOST, key: env.STEAM_API_KEY }));
}).listen(Number(env.STATUS_PORT), env.LISTEN_HOST, () => console.log("API on port " + env.STATUS_PORT));
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
`;

const hosts: BotHost[] = [];
afterEach(() => hosts.splice(0).forEach((h) => h.stop()));

function fakeBot(): { code: string; home: string; demos: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "postplant-bothost-"));
  const code = path.join(dir, "code");
  fs.mkdirSync(path.join(code, "src"), { recursive: true });
  fs.mkdirSync(path.join(code, "node_modules", "steam-user"), { recursive: true });
  fs.writeFileSync(path.join(code, "src", "main.ts"), FAKE_BOT);
  return { code, home: path.join(dir, "home"), demos: path.join(dir, "demos") };
}

async function waitFor<T>(fn: () => Promise<T>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      if (Date.now() > end) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

test("runs the bot on 127.0.0.1 with its own token and the chosen settings, and stops it", async () => {
  const { code, home, demos } = fakeBot();
  const host = new BotHost(code, home);
  hosts.push(host);
  expect(host.available()).toBe(true);
  await host.sync({ apiKey: " KEY ", pollMinutes: 7, demosDir: demos, otherDirs: ["C:/a", "C:/b"] });
  const link = host.link()!;
  expect(link.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(link.token).toHaveLength(48);
  const got = await waitFor(async () => (await fetch(`${link.url}/api/status`, { headers: { Authorization: `Bearer ${link.token}` } })).json());
  expect(got).toEqual({ demos, others: ["C:/a", "C:/b"].join(path.delimiter), poll: "7", host: "127.0.0.1", key: "KEY" });
  expect(fs.existsSync(path.join(home, "data"))).toBe(true);

  await host.sync(null);
  expect(host.link()).toBeNull();
  expect(host.status().running).toBe(false);
  await waitFor(async () => {
    const alive = await fetch(`${link.url}/api/status`).then(() => true, () => false);
    if (alive) throw new Error("still running");
  });
});

test("doesn't start without an API key or without the bot's code", async () => {
  const { code, home, demos } = fakeBot();
  const host = new BotHost(code, home);
  hosts.push(host);
  await host.sync({ apiKey: "", pollMinutes: 10, demosDir: demos });
  expect(host.link()).toBeNull();
  expect(host.status().error).toMatch(/API key/);

  const missing = new BotHost(path.join(code, "nope"), home);
  hosts.push(missing);
  await missing.sync({ apiKey: "KEY", pollMinutes: 10, demosDir: demos });
  expect(missing.status()).toMatchObject({ available: false, running: false });
  expect(missing.status().error).toMatch(/doesn't include/);
});
