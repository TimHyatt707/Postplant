import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { BotHost } from "./bot-host.ts";
import { reveal } from "./secrets.ts";

// A stand-in bot: answers /api/status with the settings it was started with, quits when stdin closes.
const FAKE_BOT = `
import http from "node:http";
const env = process.env;
http.createServer((req, res) => {
  const ok = req.headers.authorization === "Bearer " + env.BOT_TOKEN;
  res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
  res.end(JSON.stringify({ demos: env.DEMOS_DIR, others: env.OTHER_DEMO_DIRS, poll: env.POLL_MINUTES, host: env.LISTEN_HOST, key: env.STEAM_API_KEY, loginKey: env.LOGIN_KEY }));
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
  expect(got).toEqual({ demos, others: ["C:/a", "C:/b"].join(path.delimiter), poll: "7", host: "127.0.0.1", key: "KEY", loginKey: expect.stringMatching(/^[0-9a-f]{64}$/) });
  // The key is only on disk encrypted, and stays the same for the next run.
  const stored = fs.readFileSync(path.join(home, "login-key"), "utf8");
  expect(stored).toMatch(/^dpapi:/);
  expect(reveal(stored)).toBe(got.loginKey);
  expect(fs.existsSync(path.join(home, "data"))).toBe(true);

  await host.sync(null);
  expect(host.link()).toBeNull();
  expect(host.status().running).toBe(false);
  await waitFor(async () => {
    const alive = await fetch(`${link.url}/api/status`).then(() => true, () => false);
    if (alive) throw new Error("still running");
  });
});

test("keeps the login key between runs, and replaces one from another PC", async () => {
  const { code, home, demos } = fakeBot();
  const keyFile = path.join(home, "login-key");
  const run = async () => {
    const host = new BotHost(code, home);
    hosts.push(host);
    await host.sync({ apiKey: "KEY", pollMinutes: 10, demosDir: demos });
    host.stop();
    return { stored: fs.readFileSync(keyFile, "utf8"), log: host.status().log.join() };
  };
  const first = await run();
  expect((await run()).stored).toBe(first.stored);
  const foreign = `dpapi:${Buffer.from("another account").toString("base64")}`;
  fs.writeFileSync(keyFile, foreign);
  const moved = await run();
  expect(reveal(moved.stored)).toMatch(/^[0-9a-f]{64}$/);
  expect(moved.log).toMatch(/Log it in again/);
  expect(fs.readFileSync(`${keyFile}.old`, "utf8")).toBe(foreign);
});

test("switched off while starting, it stays off", async () => {
  const { code, home, demos } = fakeBot();
  const host = new BotHost(code, home);
  hosts.push(host);
  const starting = host.sync({ apiKey: "KEY", pollMinutes: 10, demosDir: demos });
  await host.sync(null);
  await starting;
  expect(host.status().running).toBe(false);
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
